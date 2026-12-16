import asyncio
import json
import math
import struct
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import websockets
from mcap_ros2.reader import read_ros2_messages

BAG_PATH = "bags/campus_mavero_full/campus_mavero_0.mcap"
WS_PORT = 8090
MJPEG_PORT = 8080

# Pre-mapped campus buildings in local map coordinates (meters relative to GPS origin).
# Rendered in COLOR ("building") while live LiDAR detections render in B&W ("building_live").
PREMAPPED_BUILDINGS = [
    {"id": 9001, "x": 18.0, "y": 14.0, "yaw": 0.0, "length": 16.0, "width": 9.0, "height": 7.5},
    {"id": 9002, "x": 18.0, "y": -14.0, "yaw": 0.0, "length": 16.0, "width": 9.0, "height": 7.5},
    {"id": 9003, "x": 45.0, "y": 14.0, "yaw": 0.0, "length": 18.0, "width": 9.0, "height": 8.0},
    {"id": 9004, "x": 45.0, "y": -14.0, "yaw": 0.0, "length": 18.0, "width": 9.0, "height": 8.0},
    {"id": 9005, "x": -15.0, "y": 16.0, "yaw": 0.3, "length": 20.0, "width": 10.0, "height": 8.5},
    {"id": 9006, "x": -35.0, "y": -16.0, "yaw": -0.2, "length": 22.0, "width": 10.0, "height": 8.5},
]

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
    "live_buildings": [],
}
clients = set()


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
                time.sleep(0.05)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, format, *args):
        pass


def start_mjpeg_server():
    server = ThreadingHTTPServer(("0.0.0.0", MJPEG_PORT), MJPEGHandler)
    print(f"[MJPEG] Streaming camera at http://127.0.0.1:{MJPEG_PORT}/stream")
    server.serve_forever()


def gps_distance_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def extract_raw_clusters(pc_msg):
    """Extract raw building-scale wall clusters from sensor_msgs/PointCloud2."""
    point_step = int(pc_msg.point_step)
    data = bytes(pc_msg.data)
    if point_step < 12 or not data:
        return []

    offsets = {f.name: int(f.offset) for f in pc_msg.fields}
    ox, oy, oz = offsets.get("x", 0), offsets.get("y", 4), offsets.get("z", 8)

    stride = point_step * 4
    grid = {}
    cell_size = 2.0

    for i in range(0, len(data) - point_step + 1, stride):
        x, y, z = struct.unpack_from("<fff", data, i + ox) if (ox == 0 and oy == 4 and oz == 8) else (
            struct.unpack_from("<f", data, i + ox)[0],
            struct.unpack_from("<f", data, i + oy)[0],
            struct.unpack_from("<f", data, i + oz)[0],
        )
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
            continue
        if z < 1.0 or z > 5.5 or abs(y) < 3.5:
            continue
        dist2 = x * x + y * y
        if dist2 < 12.0 or dist2 > 1225.0:
            continue

        gx = int(math.floor(x / cell_size))
        gy = int(math.floor(y / cell_size))
        cell = grid.get((gx, gy))
        if cell is None:
            grid[(gx, gy)] = [x, x, y, y, z, 1]
        else:
            if x < cell[0]: cell[0] = x
            if x > cell[1]: cell[1] = x
            if y < cell[2]: cell[2] = y
            if y > cell[3]: cell[3] = y
            if z > cell[4]: cell[4] = z
            cell[5] += 1

    dense_cells = {k: v for k, v in grid.items() if v[5] >= 8 and v[4] >= 2.2}
    visited = set()
    clusters = []

    for start_key in dense_cells:
        if start_key in visited:
            continue
        stack = [start_key]
        visited.add(start_key)
        min_x = min_y = float("inf")
        max_x = max_y = float("-inf")
        max_z = 2.5
        total_pts = 0

        while stack:
            cx, cy = stack.pop()
            c = dense_cells[(cx, cy)]
            min_x = min(min_x, c[0])
            max_x = max(max_x, c[1])
            min_y = min(min_y, c[2])
            max_y = max(max_y, c[3])
            max_z = max(max_z, c[4])
            total_pts += c[5]

            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nb = (cx + dx, cy + dy)
                if nb in dense_cells and nb not in visited:
                    visited.add(nb)
                    stack.append(nb)

        span_x = max(2.0, min(16.0, max_x - min_x))
        span_y = max(2.0, min(10.0, max_y - min_y))
        cx_mid = (min_x + max_x) * 0.5
        cy_mid = (min_y + max_y) * 0.5

        if abs(cy_mid) >= 4.2 and max(span_x, span_y) >= 3.2 and total_pts >= 20:
            clusters.append({
                "x": cx_mid,
                "y": cy_mid,
                "length": span_x,
                "width": span_y,
                "height": min(8.5, max(3.5, max_z + 1.0)),
            })
            if len(clusters) >= 12:
                break

    return clusters


class BuildingTracker:
    """Maintains persistent IDs and exponential smoothing so live buildings never pop or jitter."""
    def __init__(self):
        self.tracks = {}  # id -> dict with x, y, length, width, height, misses
        self.next_id = 1001

    def update(self, detections):
        used_tracks = set()
        updated = {}

        # Match each detection to closest existing track within 4.5m
        for det in detections:
            best_id = None
            best_dist = 4.5
            for tid, tr in self.tracks.items():
                if tid in used_tracks:
                    continue
                d = math.hypot(det["x"] - tr["x"], det["y"] - tr["y"])
                if d < best_dist:
                    best_dist = d
                    best_id = tid

            if best_id is not None:
                used_tracks.add(best_id)
                tr = self.tracks[best_id]
                alpha = 0.25  # smooth low-pass filter
                updated[best_id] = {
                    "x": (1.0 - alpha) * tr["x"] + alpha * det["x"],
                    "y": (1.0 - alpha) * tr["y"] + alpha * det["y"],
                    "length": (1.0 - alpha) * tr["length"] + alpha * det["length"],
                    "width": (1.0 - alpha) * tr["width"] + alpha * det["width"],
                    "height": (1.0 - alpha) * tr["height"] + alpha * det["height"],
                    "misses": 0,
                }
            else:
                tid = self.next_id
                self.next_id += 1
                updated[tid] = {
                    "x": det["x"],
                    "y": det["y"],
                    "length": det["length"],
                    "width": det["width"],
                    "height": det["height"],
                    "misses": 0,
                }

        # Hold unmatched tracks for up to 3 scans (~0.75s) to prevent flicker
        for tid, tr in self.tracks.items():
            if tid not in used_tracks and tr["misses"] < 3:
                tr_copy = dict(tr)
                tr_copy["misses"] += 1
                updated[tid] = tr_copy

        self.tracks = updated
        return [
            {
                "id": tid,
                "class": "building_live",
                "x": round(tr["x"], 2),
                "y": round(tr["y"], 2),
                "yaw": 0.0,
                "length": round(tr["length"], 2),
                "width": round(tr["width"], 2),
                "height": round(tr["height"], 2),
            }
            for tid, tr in self.tracks.items()
        ]


def map_to_ego_buildings(ego_x, ego_y, ego_yaw):
    """Transform pre-mapped colored buildings from map frame into current ego frame."""
    cos_y = math.cos(-ego_yaw)
    sin_y = math.sin(-ego_yaw)
    out = []
    for b in PREMAPPED_BUILDINGS:
        dx = b["x"] - ego_x
        dy = b["y"] - ego_y
        ex = cos_y * dx - sin_y * dy
        ey = sin_y * dx + cos_y * dy
        if ex * ex + ey * ey > 6400.0:
            continue
        out.append({
            "id": b["id"],
            "class": "building",
            "x": round(ex, 2),
            "y": round(ey, 2),
            "yaw": round(b["yaw"] - ego_yaw, 4),
            "length": b["length"],
            "width": b["width"],
            "height": b["height"],
        })
    return out


def mcap_reader_worker():
    global latest_jpeg
    topics = ["/gps/fix", "/imu/data", "/usb_cam/image_raw/compressed", "/velodyne_points"]

    while True:
        print(f"[MCAP] Starting playback of {BAG_PATH} ...")
        first_log_ns = None
        wall_start = time.monotonic()

        pose_x, pose_y, pose_yaw = 0.0, 0.0, 0.0
        origin_gps = None
        gps_window = []
        last_imu_t = None
        last_lidar_t = -1.0
        speed_mps = 0.0
        accel_mps2 = 0.0
        steer_rad = 0.0
        gyro_bias_samples = []
        gyro_bias_z = 0.0
        tracker = BuildingTracker()
        live_buildings = []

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

            elif topic == "/velodyne_points":
                if bag_elapsed_s - last_lidar_t >= 0.25:
                    raw_clusters = extract_raw_clusters(msg.ros_msg)
                    live_buildings = tracker.update(raw_clusters)
                    last_lidar_t = bag_elapsed_s

            elif topic == "/imu/data":
                accel_mps2 = float(msg.ros_msg.linear_acceleration.x)
                raw_wz = float(msg.ros_msg.angular_velocity.z)

                # Calibrate stationary gyro bias over first 1.5s
                if bag_elapsed_s < 1.5:
                    gyro_bias_samples.append(raw_wz)
                    gyro_bias_z = sum(gyro_bias_samples) / len(gyro_bias_samples)

                wz = raw_wz - gyro_bias_z
                # Deadband removes stationary drift so buildings never spin while parked
                if abs(wz) < 0.035 or speed_mps < 0.25:
                    wz = 0.0

                if last_imu_t is not None:
                    dt_imu = bag_elapsed_s - last_imu_t
                    if 0.0 < dt_imu < 0.5:
                        pose_yaw += wz * dt_imu
                        steer_rad = 0.7 * steer_rad + 0.3 * max(-0.5, min(0.5, wz * 0.8))
                last_imu_t = bag_elapsed_s

            elif topic == "/gps/fix":
                lat = float(msg.ros_msg.latitude)
                lon = float(msg.ros_msg.longitude)
                if not (math.isnan(lat) or math.isnan(lon)) and lat != 0.0 and lon != 0.0:
                    if origin_gps is None:
                        origin_gps = (lat, lon)

                    gps_window.append((bag_elapsed_s, lat, lon))
                    while len(gps_window) > 2 and (bag_elapsed_s - gps_window[0][0]) > 1.5:
                        gps_window.pop(0)

                    if len(gps_window) >= 2:
                        t0, lat0, lon0 = gps_window[0]
                        dt = bag_elapsed_s - t0
                        if dt >= 0.5:
                            dist = gps_distance_m(lat0, lon0, lat, lon)
                            inst_speed = dist / dt
                            # Suppress <0.35 m/s GPS drift jitter when stationary
                            if inst_speed < 0.35:
                                inst_speed = 0.0
                            if inst_speed < 25.0:
                                speed_mps = 0.6 * speed_mps + 0.4 * inst_speed

                    # Only update map position when vehicle is actually moving (ZUPT)
                    if speed_mps >= 0.35:
                        raw_x = (lon - origin_gps[1]) * 111320.0 * math.cos(math.radians(origin_gps[0]))
                        raw_y = (lat - origin_gps[0]) * 110540.0
                        pose_x = 0.75 * pose_x + 0.25 * raw_x
                        pose_y = 0.75 * pose_y + 0.25 * raw_y

            with state_lock:
                latest_state["t_ms"] = round(bag_elapsed_s * 1000.0, 1)
                latest_state["speed_mps"] = round(speed_mps, 3)
                latest_state["steer_rad"] = round(steer_rad, 4)
                latest_state["accel_mps2"] = round(accel_mps2, 3)
                latest_state["pose_x"] = round(pose_x, 3)
                latest_state["pose_y"] = round(pose_y, 3)
                latest_state["pose_yaw"] = round(pose_yaw, 4)
                latest_state["live_buildings"] = live_buildings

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

        premapped = map_to_ego_buildings(s["pose_x"], s["pose_y"], s["pose_yaw"])
        combined_objects = premapped + s["live_buildings"]

        objects_msg = {
            "source": "mavero",
            "type": "objects",
            "t_ms": t_ms,
            "frame": "ego",
            "objects": combined_objects,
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
