# Mavero ADAS Dashboard & MCAP Bridge

Streams ROS 2 `.mcap` sensor recordings (`campus_mavero_full`) into the `schema/v1` ADAS Dashboard with fused `/gps/fix` + `/imu/data` telemetry and live `/usb_cam` MJPEG video.

## Setup
1. Clone this repository and install dependencies:
   git clone <YOUR_REPO_URL>
   cd adas-dashboard
   npm install
   python3 -m venv .venv && source .venv/bin/activate
   pip install websockets mcap mcap-ros2-support jsonschema

2. Place `campus_mavero_0.mcap` in `bags/campus_mavero_full/`.

## Run
Terminal 1 (Bridge):
   source .venv/bin/activate && python3 mcap_bridge.py

Terminal 2 (Frontend):
   npm run dev

Open in browser:
   http://localhost:5173/?camera=http://127.0.0.1:8080/stream
