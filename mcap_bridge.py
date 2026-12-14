import asyncio
import json
import math
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import websockets
from mcap_ros2.reader import read_ros2_messages

BAG_PATH = "bags/campus_mavero_full/campus_mavero_0.mcap"
WS_PORT = 8090
MJPEG_PORT = 8080

# Shared state updated by background MCAP reader thread
state_lock = threading.Lock()
latest_jpeg = None
latest_state = {
    "t_ms": 0.0,
    "speed_mps": 0.0,
    "steer_rad": 0.0,
    "accel_mps2": 0.0,
    "pose_x": 0.0,
    "pose_y": 0.0,
    "pose_yaw": 0.0,
}
clients = set()


def quat_to_yaw(q):
    siny_cosp = 2.0 * (q.w * q.z + q.x * q.y)
    cosy_cosp = 1.0 - 2.0 * (q.y * q.y + q.z * q.z)
    return math.atan2(siny_cosp, cosy_cosp)


def invert_2d_tf(tx, ty, yaw):
    """Invert transform (/base_link -> /local_map) to get base_link pose in local_map."""
    cos_y = math.cos(yaw)
    sin_y = math.sin(yaw)
    x_map = -(cos_y * tx + sin_y * ty)
    y_map = -(-sin_y * tx + cos_y * ty)
    yaw_map = math.atan2(-sin_y, cos_y)
    return x_map, y_map, yaw_map


class MJPEGHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if not self.path.startswith("/stream"):
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        try:
            while True:
                if latest_jpeg is not None:
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\n\r\n")
                    self.wfile.write(latest_jpeg)
                    self.wfile.write(b"\r\n")
                time.sleep(0.05)  # ~20 FPS
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, format, *args):
        pass


def start_mjpeg_server():
    server = ThreadingHTTPServer(("0.0.0.0", MJPEG_PORT), MJPEGHandler)
    print(f"[MJPEG] Streaming camera at http://127.0.0.1:{MJPEG_PORT}/stream")
    server.serve_forever()


def gps_distance_m(lat1, lon1, lat2, lon2):
    """Haversine distance in meters between two WGS84 coordinates."""
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))

def mcap_reader_worker():
    """Runs in a background thread so heavy disk I/O never blocks WebSockets."""
    global latest_jpeg
    topics = ["/tf", "/gps/fix", "/imu/data", "/usb_cam/image_raw/compressed"]

    while True:
        print(f"[MCAP] Starting playback of {BAG_PATH} ...")
        first_log_ns = None
        wall_start = time.monotonic()

        pose_x, pose_y, pose_yaw = 0.0, 0.0, 0.0
        origin_gps = None
        gps_window = []  # store (t_s, lat, lon) over last 1.0s
        last_imu_t = None
        speed_mps = 0.0
        accel_mps2 = 0.0
        steer_rad = 0.0

        for msg in read_ros2_messages(BAG_PATH, topics=topics):
            if first_log_ns is None:
                first_log_ns = msg.log_time_ns

            bag_elapsed_s = (msg.log_time_ns - first_log_ns) / 1e9
            wall_elapsed_s = time.monotonic() - wall_start
            if bag_elapsed_s > wall_elapsed_s:
                time.sleep(bag_elapsed_s - wall_elapsed_s)

            topic = msg.channel.topic

            if topic == "/usb_cam/image_raw/compressed":
                latest_jpeg = bytes(msg.ros_msg.data)

            elif topic == "/imu/data":
                accel_mps2 = float(msg.ros_msg.linear_acceleration.x)
                wz = float(msg.ros_msg.angular_velocity.z)
                if last_imu_t is not None:
                    dt_imu = bag_elapsed_s - last_imu_t
                    if 0.0 < dt_imu < 0.5:
                        pose_yaw += wz * dt_imu
                        # Map yaw rate directly to steering visualization (-0.5 to +0.5 rad)
                        steer_rad = max(-0.5, min(0.5, wz * 0.8))
                last_imu_t = bag_elapsed_s

            elif topic == "/gps/fix":
                lat = float(msg.ros_msg.latitude)
                lon = float(msg.ros_msg.longitude)
                if not (math.isnan(lat) or math.isnan(lon)) and lat != 0.0 and lon != 0.0:
                    if origin_gps is None:
                        origin_gps = (lat, lon)
                    pose_x = (lon - origin_gps[1]) * 111320.0 * math.cos(math.radians(origin_gps[0]))
                    pose_y = (lat - origin_gps[0]) * 110540.0

                    gps_window.append((bag_elapsed_s, lat, lon))
                    # Keep samples from the last ~1.0 second for clean low-speed calculation
                    while len(gps_window) > 2 and (bag_elapsed_s - gps_window[0][0]) > 1.0:
                        gps_window.pop(0)

                    if len(gps_window) >= 2:
                        t0, lat0, lon0 = gps_window[0]
                        dt = bag_elapsed_s - t0
                        if dt >= 0.4:
                            dist = gps_distance_m(lat0, lon0, lat, lon)
                            inst_speed = dist / dt
                            if inst_speed < 25.0:
                                speed_mps = 0.5 * speed_mps + 0.5 * inst_speed

            with state_lock:
                latest_state["t_ms"] = round(bag_elapsed_s * 1000.0, 1)
                latest_state["speed_mps"] = round(speed_mps, 3)
                latest_state["steer_rad"] = round(steer_rad, 4)
                latest_state["accel_mps2"] = round(accel_mps2, 3)
                latest_state["pose_x"] = round(pose_x, 3)
                latest_state["pose_y"] = round(pose_y, 3)
                latest_state["pose_yaw"] = round(pose_yaw, 4)

        print("[MCAP] Reached end of bag, looping...")

async def ws_handler(websocket):
    clients.add(websocket)
    print(f"[WS] Client connected ({len(clients)} total)")
    with state_lock:
        t_ms = latest_state["t_ms"]
    hello_msg = {
        "source": "mavero",
        "type": "hello",
        "t_ms": t_ms,
        "schema": 1,
        "roles": ["stack", "vehicle"],
        "name": "Mavero",
        "device": "MCAP Replay",
    }
    await websocket.send(json.dumps(hello_msg))
    try:
        async for _ in websocket:
            pass
    finally:
        clients.discard(websocket)
        print(f"[WS] Client disconnected ({len(clients)} total)")


async def broadcast_loop():
    """Always broadcasts at 10 Hz without waiting on disk I/O."""
    while True:
        await asyncio.sleep(0.1)
        if not clients:
            continue

        with state_lock:
            s = dict(latest_state)

        t_ms = s["t_ms"]
        ego_msg = {
            "source": "mavero",
            "type": "ego",
            "t_ms": t_ms,
            "speed_mps": s["speed_mps"],
            "steer_rad": s["steer_rad"],
            "accel_mps2": s["accel_mps2"],
            "pose_map": {
                "x": s["pose_x"],
                "y": s["pose_y"],
                "yaw": s["pose_yaw"],
            },
        }

        steer = s["steer_rad"]
        traj_msg = {
            "source": "mavero",
            "type": "trajectory",
            "t_ms": t_ms,
            "frame": "ego",
            "width_m": 2.0,
            "pts": [
                [round(i * 1.5, 2), round(0.12 * steer * (i ** 1.6), 3)]
                for i in range(1, 13)
            ],
            "behavior": "keep_lane",
        }
        objects_msg = {
            "source": "mavero",
            "type": "objects",
            "t_ms": t_ms,
            "frame": "ego",
            "objects": [],
        }

        for payload in (ego_msg, traj_msg, objects_msg):
            raw = json.dumps(payload)
            await asyncio.gather(*(c.send(raw) for c in list(clients)), return_exceptions=True)


async def main():
    threading.Thread(target=start_mjpeg_server, daemon=True).start()
    threading.Thread(target=mcap_reader_worker, daemon=True).start()
    async with websockets.serve(ws_handler, "0.0.0.0", WS_PORT):
        print(f"[WS] Serving ADAS stack stream on ws://127.0.0.1:{WS_PORT}/stack")
        await broadcast_loop()


if __name__ == "__main__":
    asyncio.run(main())
