# ADAS dashboard: design

Date: 2026-09-21
Status: approved design, implementation starts 2026-09-28
Tracking issue: the repository issue named "Tracking: CES 2027 dashboard".

## 1. Goal

A browser page that shows what an automated driving stack sees, plans and does. A visitor with no technical background must understand it in a few seconds. The first use is the Autoware Foundation booth at CES 2027. There, the stack is VisionPilot on a Renesas R-Car X5H board and the world is a CARLA simulation. If VisionPilot fails, a Safety Island on the board's Cortex-R52 core stops the car.

The page is not tied to VisionPilot or CARLA. Its input is a small set of JSON messages over WebSocket. Any driving stack can feed it through a thin adapter, for example VisionPilot, Autoware or an end-to-end model. The same holds for any vehicle, real or simulated, and for any map source. The repository will move to the Autoware Foundation organization later, so everything in it follows Autoware conventions: Apache-2.0, English only, DCO sign-off on every commit, and no vendor name in the code.

The visitor must get one sentence from the screen. The stack drives the car. If the stack fails, the Safety Island stops it.

## 2. Roles and responsibilities

| Part                                                      | Where                                              | Who                                                          |
| --------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| Frontend (this repository)                                | `src/`, static build in `dist/`                    | MulticoreWare                                                |
| Message schema, recordings, replay tool (this repository) | `schema/`, `recordings/`, `tools/`                 | Autoware Foundation side (Yutaka Kondo), ready before week 1 |
| VisionPilot adapter, `stack` role                         | `vision_pilot` repository, C++                     | Autoware Foundation side                                     |
| CARLA adapter, `vehicle` and `map` roles                  | this repository, `adapters/carla/`, Python         | Autoware Foundation side                                     |
| Safety Island adapter, `supervisor` role                  | this repository, `adapters/safety_island/`, Python | Autoware Foundation side                                     |

MulticoreWare works only in this repository and only against the replay tool until the bench integration in week 5. Every frontend feature must run from a recording, with no hardware.

## 3. Decisions

These decisions were taken in the design session on 2026-09-21 with mockups. They are fixed unless a weekly review changes them.

1. Layout: theater. The 3D scene fills the page. The camera image is a small picture-in-picture window at the top right that the operator can minimize. Numbers and status sit in a small panel at the bottom left and never compete with the scene.
2. Alerts are drawn where the cause is. The lead vehicle gets a ring, the trajectory changes its color, the crossed lane line changes its color: red for `critical`, yellow for `warn`. A short pill at the top center names the alert in plain words. There is no permanent alert bar.
3. Takeover keeps the scene alive. If the stack is lost, its layers fade to ghosts. If the supervisor takes control, the page frame turns amber and the pill explains. The ego vehicle keeps moving and slowing on real vehicle data until it stops. No modal card, no event timeline.
4. Camera: a low chase camera behind and above the ego vehicle, about 22 degrees down. It looks 24 m ahead, so the ego sits low in the view and the traffic ahead spreads over the middle, not along the top edge. Pitch, distance and look-ahead are configuration values. A second, higher preset exists for tuning on the booth monitor.
5. Style: dark matte. Flat, lightly shaded solids on a dark gradient, one key light, soft shadows. A light theme uses the same layout with different color tokens.
6. Layers: map lanes in grey to the horizon. Perceived lane lines in cyan, only where the stack reports them. The planned trajectory as a green ribbon. Objects as meshes. The ego vehicle as a white mesh.
7. Other vehicles come from the stack only. Ground truth positions from the simulator are not drawn.
8. All on-screen text is English.
9. The status panel shows: speed and speed limit, steering and pedal, and one line with the stack name and device. The lead vehicle distance and time gap show on the label above the lead vehicle only.

## 4. Architecture

```text
stack adapter      ──ws──┐
vehicle adapter    ──ws──┤
map adapter        ──ws──┼──▶  browser page (this repository)
supervisor adapter ──ws──┘

replay tool (tools/replay.py) ──ws──▶ browser page   (development, no hardware)
```

Four roles feed the page. Each role is a WebSocket endpoint that sends JSON text frames. The page holds the latest message of each type per endpoint and draws from that. The state is keyed per endpoint, never globally, because two endpoints send the same type. The stack and the supervisor both send `status`, and section 6.3 must tell one from the other. They both send `alerts`, and the page shows the union of the two lists. An empty list clears only the alerts of the endpoint that sent it. The page never sends data back, except an optional `{"type":"ping"}`.

| Role         | Sends                                      | Example sources                                                    |
| ------------ | ------------------------------------------ | ------------------------------------------------------------------ |
| `stack`      | what the driving stack perceives and plans | VisionPilot, Autoware planning and perception, an end-to-end model |
| `vehicle`    | ego motion and pose                        | CARLA, a real vehicle CAN bridge, Autoware `kinematic_state`       |
| `map`        | static lane geometry                       | CARLA OpenDRIVE, Lanelet2, an HD map                               |
| `supervisor` | who controls the car and why               | Safety Island on the Cortex-R52, Autoware MRM, a driver takeover   |

One endpoint can carry more than one role. The `hello` message lists the roles that an endpoint carries. In the CES setup, the VisionPilot process on the board serves `stack`. On the CARLA host, one Python process serves `vehicle` and `map` on the `world` endpoint, and a second one serves `supervisor` on the `supervisor` endpoint. Each has one dependency, the CARLA client or ROS 2, and one can fail while the other keeps running.

The page reads `config.json` next to `index.html`. The page URL overrides it key by key (section 7), for example `index.html?stack=ws://192.168.0.20:8090/stack&world=ws://127.0.0.1:8091/world`. Endpoint names in the URL and in `config.json` are free. The page connects to all of them and learns the roles from `hello`.

## 5. Message schema

The schema is versioned. JSON Schema files live in `schema/v1/`. The page rejects an endpoint whose `hello.schema` is not `1` and shows the reason in the bottom left corner.

### 5.1 Conventions

- Every message is one JSON object in one WebSocket text frame.
- Every message has `source` (a short name for the sender), `type`, and `t_ms` (the sender's monotonic clock in milliseconds). Clocks of different senders are not aligned. The page does not try to align them.
- Units: meters, radians, meters per second, meters per second squared. Angles are counterclockwise positive.
- Frames: `ego` is x forward, y left, z up, origin at the center of the ego vehicle's rear axle on the ground. `map` is the map's own fixed frame. A message with geometry names its frame. If no `vehicle` message with `pose_map` exists, `map` frame geometry is not drawn.
- Fields marked `?` are optional. Unknown fields are ignored.
- The page drops a message of a known type when a required array field is not an array or a required number field is not a number, so one malformed message cannot freeze the screen.

### 5.2 Messages

`hello`, sent once right after the connection opens:

```json
{
  "source": "visionpilot",
  "type": "hello",
  "t_ms": 0,
  "schema": 1,
  "roles": ["stack"],
  "name": "VisionPilot",
  "device": "R-Car X5H NPU"
}
```

`ego` (role `vehicle`, 10 to 50 Hz). `steer_rad` is the road wheel angle, left positive, as CARLA and Autoware report it.

```json
{
  "source": "carla",
  "type": "ego",
  "t_ms": 812345.6,
  "speed_mps": 11.9,
  "steer_rad": -0.02,
  "accel_mps2": 0.4,
  "pose_map": { "x": 12.3, "y": -45.6, "yaw": 1.57 }
}
```

`objects` (role `stack`, every perception frame). `class` is a free string. A stack that does not know the kind of an object leaves `class` out, as a camera stack does for a vehicle. The page has meshes for `car`, `suv`, `truck`, `bus`, `trailer`, `pedestrian`, `cyclist` and `bicycle`. An object without `class` is drawn with the `car` mesh, a sedan. Any other class is drawn as a box. `id` is stable across frames for the same object, so the page can interpolate motion and fade objects in and out. `lead` marks the closest object in the ego path. `predicted_paths?` is a list of point lists with a `confidence` each, reserved for stacks that predict motion. In schema 1 the page ignores it.

```json
{
  "source": "visionpilot",
  "type": "objects",
  "t_ms": 812345.6,
  "frame": "ego",
  "objects": [
    {
      "id": 7,
      "class": "car",
      "x": 32.1,
      "y": -0.3,
      "yaw": 0.0,
      "length": 4.5,
      "width": 1.9,
      "height": 1.5,
      "lead": true,
      "distance_m": 32.1
    },
    {
      "id": 9,
      "class": "truck",
      "x": 61.0,
      "y": 3.4,
      "yaw": 0.0,
      "length": 10.0,
      "width": 2.4,
      "height": 3.2,
      "lead": false,
      "predicted_paths": [
        {
          "confidence": 0.8,
          "pts": [
            [62.0, 3.4],
            [70.0, 3.5]
          ]
        }
      ]
    }
  ]
}
```

`lanes` (role `stack`): the lane boundaries the stack perceived, as point lists. Send only the points the stack actually has. The page draws nothing beyond the last point.

```json
{
  "source": "visionpilot",
  "type": "lanes",
  "t_ms": 812345.6,
  "frame": "ego",
  "lanes": [
    {
      "kind": "left",
      "pts": [
        [1.0, 1.7],
        [5.0, 1.7],
        [10.0, 1.68]
      ]
    },
    {
      "kind": "right",
      "pts": [
        [1.0, -1.7],
        [5.0, -1.7],
        [10.0, -1.72]
      ]
    }
  ]
}
```

`trajectory` (role `stack`): the planned path as points. A stack that plans a curve sends samples of it, for example every meter to 150 m. `behavior?` is a free string such as `lane_change_left` or `yield`, and `stop?` is a stop point with a `reason` string. Both are reserved for stacks that plan behaviors. In schema 1 the page ignores them.

```json
{
  "source": "visionpilot",
  "type": "trajectory",
  "t_ms": 812345.6,
  "frame": "ego",
  "width_m": 2.3,
  "pts": [
    [0.5, 0.0],
    [1.5, 0.0],
    [2.5, 0.01]
  ],
  "behavior": "keep_lane",
  "stop": { "x": 48.0, "y": 0.0, "reason": "traffic_light" }
}
```

`map` (role `map`, on connect and whenever the ego moved more than 20 m, `frame` is always `map`). `features` is a list of polylines with a `kind`. The page draws `lane_solid`, `lane_dashed` and `road_edge` in schema 1 and ignores other kinds. `crosswalk`, `stop_line` and `traffic_light` are the reserved kinds for maps with such features.

```json
{
  "source": "carla",
  "type": "map",
  "t_ms": 812345.6,
  "frame": "map",
  "range_m": 200,
  "features": [
    {
      "kind": "lane_dashed",
      "pts": [
        [10.0, -40.0],
        [20.0, -40.1]
      ]
    },
    {
      "kind": "stop_line",
      "pts": [
        [48.0, -42.0],
        [48.0, -38.0]
      ]
    }
  ]
}
```

`alerts` (role `stack` or `supervisor`). The list is the full set of active alerts. An empty list clears them. `severity` is `info`, `warn` or `critical`. `text` is what the page shows. `code` is a short machine name shown in small print. `target` tells the page what to color: `lead`, `trajectory`, `lane_left`, `lane_right`, or absent.

```json
{
  "source": "visionpilot",
  "type": "alerts",
  "t_ms": 812345.6,
  "alerts": [
    { "code": "FCW", "severity": "critical", "text": "Brake: vehicle ahead", "target": "lead" }
  ]
}
```

`control` (role `stack` or `supervisor`, 10 Hz or on change). `authority` is `stack`, `supervisor`, `driver` or `remote`. The page treats the newest `control` message from any endpoint as the truth. `driver` and `remote` get the same amber frame as `supervisor` in schema 1.

```json
{
  "source": "safety_island",
  "type": "control",
  "t_ms": 523.0,
  "authority": "supervisor",
  "steer_rad": 0.0,
  "accel_mps2": -3.0
}
```

`status` (any role, 1 Hz or on change). `mode` is `active`, `standby` or `lost`. The page does not show `latency_ms` and `stages`. A console around the page can show them.

```json
{
  "source": "visionpilot",
  "type": "status",
  "t_ms": 812345.6,
  "name": "VisionPilot",
  "device": "R-Car X5H NPU",
  "mode": "active",
  "latency_ms": 24.7,
  "stages": { "pre": 1.8, "AutoDrive": 8.1, "AutoSteer": 7.2, "AutoSpeed": 6.9 },
  "speed_limit_mps": 13.4
}
```

### 5.3 Rates and reconnect

| Role         | Typical rate                 | Notes                                                     |
| ------------ | ---------------------------- | --------------------------------------------------------- |
| `stack`      | 10 to 40 Hz                  | one `objects`, `lanes`, `trajectory` per perception frame |
| `vehicle`    | 10 to 50 Hz                  |                                                           |
| `map`        | on connect, then on movement | a message is at most 1 MB                                 |
| `signals`    | reserved                     | traffic light states, not in schema 1                     |
| `supervisor` | 10 Hz                        | `control` and `status`                                    |

The page reconnects to a closed endpoint with a backoff from 0.5 s to 5 s and keeps trying forever. A closed `stack` endpoint is a meaningful event (section 6.3), not an error.

### 5.4 Growing the schema

The schema must serve stacks beyond the CES demo. That range goes from a camera-only L2 stack to an L4 stack with prediction, traffic lights and remote operation. The rules for growth are:

- A new optional field on an existing type, or a new `type`, does not change the schema version. The page ignores what it does not know.
- A renamed field, a removed field, a changed unit or a changed frame is a breaking change. It raises `hello.schema`, and the page keeps the old version for one release.
- Class names and feature kinds are strings with a recommended list, never a closed enumeration.
- Schema 1 reserves `predicted_paths`, `behavior`, `stop`, the map kinds `crosswalk`, `stop_line` and `traffic_light`, the `remote` authority, and the `signals` type. An L4 adapter can send them today. The page will draw them once the frontend supports them.
- The page ignores an unknown `type`, but the tools do not. `tools/schema.py` validates every message against the nine schema files in `schema/v1/`. It rejects a `type` that has no file, and `replay.py` and `record.py` reject it with it. To add a tenth type, add its schema file in the same commit.

An Autoware stack maps onto the roles as below. The table names the public AD API source of each role:

| Role         | Type               | AD API source                                                                                                           |
| ------------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `stack`      | `objects`          | `/api/perception/objects` (class, pose, size, predicted paths)                                                          |
| `stack`      | `trajectory`       | `/api/planning/...` trajectory and velocity factors (`stop.reason`)                                                     |
| `stack`      | `alerts`, `status` | `/api/fail_safe/mrm_state`, `/api/operation_mode/state`, diagnostics                                                    |
| `vehicle`    | `ego`              | `/api/vehicle/kinematics`, `/api/vehicle/status`                                                                        |
| `map`        | `map`              | Lanelet2 lane boundaries, crosswalks and stop lines around the ego                                                      |
| `supervisor` | `control`          | `/api/operation_mode/state`: `autonomous` is `stack`, `local` is `driver`, `remote` is `remote`, an MRM is `supervisor` |
| `signals`    | reserved           | `/api/perception/traffic_signals`                                                                                       |

The adapter is in `adapters/autoware/`. By default it reads the internal topic behind most of these AD API sources, so that a recorded drive plays back without a running AD API. Every topic is an option, and the adapter README lists each one.

## 6. Screen design

### 6.1 Layout

![Driving state](mockups/01-driving.png)

The scene fills the page at any aspect ratio. The booth monitor is 1920 by 1080. The status panel (bottom left) is about 480 by 340 px at that size. The camera picture-in-picture (top right) is about 460 by 260 px. It is an `<iframe>` of the raw camera stream URL given in the configuration. The page draws nothing on top of the camera image except the close button. The `c` key or the close button at its top right corner minimizes it to an 80 px camera button, and a click on that button restores it. These sizes are CSS px, so browser zoom (Ctrl + and Ctrl −) makes the status panel, the camera picture-in-picture and the pill larger or smaller on each screen. The browser keeps the zoom for the site. The scene does not change with the zoom.

### 6.2 Layers

![Layer legend](mockups/05-layers.png)

Bottom to top: map lanes (grey, to the horizon). Perceived lanes (cyan, only where reported). Trajectory (green ribbon, `width_m` wide). Objects (glTF meshes, blue traffic, red lead vehicle with a distance label above it). Ego (white mesh with a soft ground shadow). The ego mesh has its rear axle on `pose_map`, with the body center 1.4 m ahead. The camera follows the ego heading with a short lerp so lane changes read as the car moving sideways.

Object motion is interpolated between messages by `id`. A new `id` fades in over 300 ms. An `id` that stops arriving fades out over 500 ms. Meshes are chosen by `class`. A `class` with no mesh uses a plain box of the given size.

### 6.3 States

Two independent signals decide the state: whether the `stack` endpoint is alive, and who has `control.authority`.

| State      | Condition                                                 | Appearance                                                                                                                                                                                                                       |
| ---------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connecting | no endpoint has sent `hello`                              | dark scene and the map. A small `Waiting for vehicle...` at the bottom left. Nothing large                                                                                                                                       |
| Driving    | `stack` alive, `authority = stack`, no alert above `info` | section 6.1                                                                                                                                                                                                                      |
| Alert      | `stack` alive, an alert with `warn` or `critical`         | see below                                                                                                                                                                                                                        |
| Stack lost | `stack` endpoint closed, or `status.mode = lost`          | stack layers fade to 15 percent opacity over 500 ms, pill `<stack name> lost` that pulses like `critical`, camera PiP goes on, because the camera does not come from the stack                                                   |
| Takeover   | `authority = supervisor`                                  | Stack lost plus an amber page frame. The pill shows the supervisor's `alerts[].text` without the `code`. The speed shows a down arrow. The pedal bar shows `control.accel_mps2`. The status line shows the supervisor's `status` |
| Stopped    | Takeover and `speed_mps < 0.1` for 1 s                    | pill `Emergency Stop by <supervisor name>`, frame stays amber, held until a `stack` `status.mode = active` arrives, then a 1 s fade back to Driving                                                                              |

![Alert state](mockups/02-alert.png)

Alert: the `target` gets the color of the alert (a ring around the lead vehicle, the trajectory, a lane line). The color is red for `critical` and yellow for `warn`. The pill at the top center has the same color and shows `text` with `code` in small print. `critical` pulses the pill at 1 Hz, and `warn` is steady. A viewer can then tell a caution from a danger at a glance.

Alert hold: the pill shows one alert, and that alert stays for `alert_hold_s` (section 7) after its last frame. Only a higher alert replaces it before that: `AEB` is over the other `critical` alerts, and those are over `warn`. Of the `warn` alerts, the `FCW` is first. The level of an alert holds in the same way: a `critical` `FCW` stays red for `alert_hold_s` after its last `critical` frame. When the hold ends, the pill shows the highest alert that is active then, or it clears. The target of the alert holds with it. An alert shows from its first frame, so the hold does not delay a warning, and the page drops no alert. VisionPilot on the OpenLane clips switches between `FCW`, `AEB` and no alert from frame to frame. With a hold of 0.5 s for the full list, the pill of the clip lane_8 changed 14 times in 20 s, and 8 of these states were shorter than 1 s. With 1.5 s for the shown alert, it changes 7 times, and 1 state is shorter than 1 s.

Scene cut: if the ego `speed_mps` steps between a standstill (0.1 m/s or less) and more than 5 m/s from one `ego` message to the next, at most 0.5 s apart, the source cut to another scene. A car cannot do that. The clip player of the R-Car X5H demo does at each clip change: it sends black frames at speed 0 between two clips, so the stack forgets the last clip. The page shows no alert from the cut to the standstill until 1 s after the cut back to speed, and it clears the pill, the TTC and the `AEB` hold. VisionPilot needs some frames of a new clip: on a recorded change it sent a lane departure warning from the still frame before the clip until 0.65 s into the clip, and none after that.

Lane departure: an alert with code `LLDW` or `RLDW` is a lane departure warning to the left or to the right. The page shows it also at severity `info`, as `warn` with the code `LDW` for both sides and target `lane_left` or `lane_right`. VisionPilot sends it at `info` with target `trajectory`. The lane line of that side turns yellow. A stack that sends no `lanes` has no such line, so the page draws a yellow line 0.3 m wide on that edge of the trajectory ribbon. `ldw` (section 7) hides these warnings.

Ego lamps: the ego model shows brake lamps and hazard lamps, as a simulator does that lights its car. The page works them out by itself, so they also show for a vehicle that sends only its speed. The brake lamps are red at the rear. They are on while the ego `speed_mps` falls by 1 m/s² or more over the last 0.5 s, until it falls by less than 0.5 m/s², and while the car stands. The page uses the speed and not `accel_mps2`, because the speed of a simulator is smoother. The hazard lamps are amber at the four corners and blink at 1.5 Hz. They start in Takeover and Stopped, and with an `AEB` that the page shows. They stay on until the car is 1 m/s faster than its slowest speed since the start, so they are on through the stop and while the car stands. If the car lost less than 2 m/s, as with a recorded clip, they end with their cause. Both lamps are off during a scene cut. On a recorded stop of the digital twin for a stopped car, the brake lamps follow the brake lamps of the simulator: on at the first brake, off while the car rolls the last meters at 4 m/s, and on again.

Trajectory hold: a `trajectory` with no points keeps the last ribbon for 500 ms. VisionPilot sends no points for a frame whose path fit is not good, and one such frame must not make the ribbon blink.

Trajectory start: a `trajectory` in the `ego` frame starts at the ego. A stack can send its path from the nearest point that it saw. VisionPilot does: its fit has no data before the first waypoint, about 9 m ahead, and its own view also draws the path from there. If the first point is 1 m to 20 m ahead, the page draws the way from the car to it, with a point each meter: a cubic that leaves the car straight ahead and meets the path with the heading of the path. The points of the message stay as sent, and the time to collision uses only them. A first point that is nearer or farther, and a `trajectory` in the `map` frame, get no way in.

Trajectory filter: the ribbon of a `trajectory` in the `ego` frame follows the path of the stack with a time constant of 0.4 s, in the lateral position of each point and in the position of its far end. A model can switch between two paths from frame to frame where the lane is not clear. VisionPilot does in the merge of the OpenLane clip lane_8: 1.5 m at 10 Hz, and its fit then keeps 15 m to 55 m of the path. The ribbon shows a calm path between the two, and a real lane change arrives in about half a second. The time is the `t_ms` of the messages. A pause of more than 1 s starts the filter anew. The time to collision uses the path as sent. A `trajectory` in the `map` frame is not filtered.

Forward collision warning: the page computes its own time to collision (TTC) to the vehicle ahead. That vehicle is the object that the `stack` marks as `lead`. Without a lead, it is the nearest object in the path: an ego frame object whose side offset from the trajectory is less than 0.035 times its `x`. The range is the `x` of the rear of that object, and the closing speed is the slope of the range over the last second, on the `stack` clock. TTC is the range divided by the closing speed. Both values come from one box, so a scale error of the range cancels. A camera has such an error at long distance. The page does not use the lead `distance_m` here, because VisionPilot's fused distance follows a stopped car late. A map frame message has no ego position, so there the range is the lead `distance_m`.

The closing speed needs five samples. A range step of more than 20 % is a different vehicle and starts a new history. If the vehicle is absent for up to 0.35 s, the page keeps the history and the warning. If the TTC is below `fcw_ttc_s` (section 7) for three frames in a row, the page adds the alert `Brake: vehicle ahead` with code `FCW`, `critical` and target `lead`. When the TTC rises 0.5 s above the threshold, the alert ends.

These values come from recorded runs. On 26 stops of the digital twin for a stopped car at 20 m/s, a limit of 4.5 s gave the warning 1.3 to 4.3 s before the `AEB` of VisionPilot, and no warning in the rest of the 42 minutes. The braking robot of the Euro NCAP AEB car-to-car test protocol reacts 1.2 s after the warning. VisionPilot starts its `AEB` at a TTC of about 2.5 s, so 3.0 s gives less than 1.2 s there.

The page shows one `FCW` for its own warning and for the `FCW` that the stack sends, at two levels. While the page warns, the `FCW` is `critical` with the text `Brake: vehicle ahead`: the TTC is below the threshold. While only the stack sends its `FCW`, the page shows it at `warn` with the text `Vehicle ahead`: the TTC is above the threshold, or the page has none. VisionPilot sets its `FCW` for a brake command from -3 to -5 m/s², so it is not an early warning and says nothing about the TTC. On the OpenLane clips it sets the `FCW` for cars that do not brake. But it comes before the `AEB` of VisionPilot. It also comes when no box is in the path, and the page then has no TTC. A stack `AEB` shows over the `FCW` and does not pulse, because the car brakes by itself. `AEB` also turns the trajectory red.

The page shows the `AEB` of the stack only on a collision course: the page has a TTC below 6 s, the scale of the TTC bar, or the page already holds the `AEB`. Without that, the `AEB` counts as the `FCW` of the stack. VisionPilot sets its `AEB` for a brake command below -5 m/s², whatever the cause. In the merge of the OpenLane clip lane_8 its path is 13 m to 21 m long for a frame, with a bend of about 30 m radius. Its curve speed limit then commands a hard brake, and no vehicle is near. On 30 stops of the digital twin and 10 stops of the R-Car X5H bench for a stopped car, the page had such a TTC at the first `AEB` frame in 39 stops, and 0.4 s later in one. On the clips lane_1, lane_6 and lane_8, 3 of 90 `AEB` frames had it.

The page holds the `AEB` until the car stands. VisionPilot sets its `AEB` for a brake command below -5 m/s², and that command gets weaker seconds before the stop. The hold ends when the ego `speed_mps` is 0.1 m/s or less. It also ends when the car is 1 m/s faster than its slowest speed since the `AEB`, and 20 s after the last stack `AEB`. If the car lost less than 2 m/s since the first `AEB`, the page does not hold the `AEB`. This is the case with a recorded clip, where the car does not react to the brake command. The page clears its warning and the hold in Stack lost, Takeover and Stopped.

A TTC bar under the pill shows the TTC on a scale from 0 to 6 s. A marker and the value show the current TTC. The bar shows only while the pill shows the `FCW`. An `FCW` that has no TTC shows the bar with no marker. The part below `fcw_ttc_s` is amber and the rest is green. The bar hides during `AEB`: the car brakes then, and the TTC gets longer. The bar also hides in Stack lost, Takeover and Stopped.

![Takeover state](mockups/03-takeover.png)

![Stopped state](mockups/04-stopped.png)

If the `vehicle` endpoint closes, the ego vehicle stops at its last pose. A small `vehicle link lost` appears at the bottom left. If the `map` endpoint is absent, the map layer is not drawn. The page never shows a dialog or a stack trace.

### 6.4 Status panel

Bottom left, in this order. Speed as a large number with the unit. The speed limit in a small rounded box. A steering wheel icon that rotates with `steer_rad` times 15, a typical steering ratio, so that it turns like a real steering wheel. A horizontal pedal bar: green right of center for acceleration, red left of center for braking, amber during Takeover. One small line `<name> · <device>`. `units` in the configuration selects `mph` or `km/h`.

### 6.5 Style

Dark matte by default. Background gradient `#0b0f14` to `#1c2530`. Road `#161d26`. Map lanes `#4b5661`. Perceived lanes `#22d3ee`. Trajectory `#22c55e`, drawn at 40 percent opacity and ghosted to 8 percent in Stack lost. Traffic `#3b82f6`. Lead vehicle `#ef4444`. Ego `#d9d9d9`. Alert `#b91c1c`. Warn `#facc15`. Takeover `#fb923c`. All colors are CSS custom properties so the light theme (`t` key) only redefines tokens. Meshes use a flat material with one directional key light and a soft contact shadow. No bloom, no post-processing.

Lane lines, road edges and the lead vehicle ring are flat strips on the road, 0.15 m wide, so they get thinner with distance. A dashed lane has 3 m dashes and 6 m gaps.

Text in the scene uses a system sans-serif font. The pill text is 40 px at browser zoom 100%. A long pill text wraps to more lines and stays clear of the camera picture-in-picture. The speed number is at least 40 px. The lead vehicle label is bold 20 px at every distance and shows the same distance and gap as the status panel.

## 7. Operator controls and configuration

Keyboard, plus the two camera buttons of section 6.1:

| Key | Action                                      |
| --- | ------------------------------------------- |
| `c` | minimize or restore the camera PiP          |
| `t` | dark or light theme                         |
| `f` | fullscreen                                  |
| `1` | camera preset chase (default)               |
| `2` | camera preset high                          |
| `r` | reset state (clears Stopped, clears alerts) |

`config.json`:

```json
{
  "endpoints": {
    "stack": "ws://192.168.0.20:8090/stack",
    "world": "ws://127.0.0.1:8091/world",
    "supervisor": "ws://127.0.0.1:8092/supervisor"
  },
  "camera_url": "data:text/html,<body style='margin:0;overflow:hidden;background:black'><img src='http://127.0.0.1:8080/stream?topic=/carla/hero/main_cam/image&type=mjpeg&quality=80&width=640&height=360' onerror='setTimeout(()=>{this.src=this.src},1000)' style='width:100%25;height:100%25;object-fit:cover'>",
  "units": "mph",
  "theme": "dark",
  "fcw_ttc_s": 3.0,
  "camera": {
    "chase": { "pitch_deg": 22, "distance_m": 11, "lookahead_m": 24 },
    "high": { "pitch_deg": 50, "distance_m": 60, "lookahead_m": 30 }
  }
}
```

URL query parameters override `config.json` key by key.

`fcw_ttc_s` is the time to collision in seconds below which the page warns (section 6.3). Without the key, the page uses 3.0 s. Use 4.5 s for a stack that brakes as early as VisionPilot at 20 m/s.

`alert_hold_s` is the time in seconds that the pill keeps an alert after its last frame (section 6.3). Without the key, the page uses 1.5 s.

`ldw` set to `false` hides the lane departure warnings (section 6.3). In the query, use `ldw=0` or `ldw=1`. Use it for a setup whose stack reports a lane departure all the time, for example with a camera that is not calibrated.

`device` replaces the device text of the status line (section 6.4), by role: `{ "stack": "HPC", "supervisor": "" }`. An empty text hides the device. In the query, use `device.stack=HPC` and `device.supervisor=`. Use it where the page must name the kind of computer and not its product name. Without the key, the line shows the `device` of the `status` message.

Both camera presets use a 45° vertical field of view. The camera follows the last `pose_map` of the ego. A vehicle that sends no `pose_map`, for example the clip player of the booth, keeps the ego at the origin, and the preset applies there too.

On the bench, `camera_url` is a one-line `data:` page that stretches the MJPEG stream of `web_video_server` (section 15) over the whole PiP. A plain stream URL would show the image at its own size inside the `<iframe>`, with a margin and scroll bars.

The page loads the `<iframe>` once. If the stream is not up yet, the image fails, so its `onerror` asks for the stream again after 1 s. Without it, a page opened before `web_video_server` keeps a broken image until someone reloads it (board 2, 2026-10-20).

## 8. Frontend stack and repository layout

- Vite, TypeScript, three.js. No UI framework, no CSS framework. Node 22 LTS.
- `npm run build` produces `dist/`, a static folder that any HTTP server can serve. `npm run dev` serves it with hot reload. `python3 -m http.server 8070 -d dist` is enough on the booth. Do not use the default port 8000 on the CARLA host: the CARLA Traffic Manager binds it, and the bridge then fails at start (2026-10-20).
- Tests with Vitest: the state machine (section 6.3) and the frame transforms (`map` to `ego`). One replay smoke test that loads a recording and makes sure that all six states are reached. No end-to-end browser tests are required.
- Lint and format with the repository's `pre-commit` configuration: prettier, markdownlint-cli2, ruff, ruff-format, and the generic pre-commit hooks. ESLint and cspell arrive in W1, because the frontend code will then exist for cspell's word list and for ESLint to lint. CI runs build, tests and pre-commit on every pull request.

```text
adas-dashboard/
├── docs/            design.md, mockups/
├── schema/v1/       JSON Schema per message type
├── recordings/      JSONL recordings for development
├── tools/           replay.py, record.py, synth.py, schema.py (Python 3.12)
├── adapters/        carla/, safety_island/ (Python)
├── assets/meshes/   .glb meshes, LICENSE, convert script
├── src/             frontend
├── index.html       page entry (Vite root)
└── public/          config.json
```

## 9. Assets and licenses

The vehicle meshes come from `autoware_perception_rviz_plugin/meshes/` in `autowarefoundation/autoware_rviz_plugins`: `car`, `suv`, `truck`, `bus`, `trailer`, `pedestrian`, `cyclist`, `bicycle` as COLLADA `.dae`. They are by Sebastian Preuße under CC BY-SA 4.0. Convert them to `.glb` with a script kept in `assets/meshes/` (Blender in background mode or `assimp`). Keep the original `LICENSE` file next to the output. Credit the author in `README.md`, and show the credit on the page in the Connecting state and in the light theme footer. The `-brake` and `-indicator` variants are not used. The rviz plugin picks `car` or `suv` from the height to length ratio. If `class` is `car` and `height / length > 0.36`, the page draws the `suv` mesh. An object without `class` always gets the `car` mesh, whatever its size.

Code is Apache-2.0. Recordings are CC0.

## 10. Development without hardware

Before week 1, the repository holds a generated recording of one full run of the CES scenario. `tools/synth.py` generates it. W5 adds a recording of the live bench run next to it. The generated run stays, because only it plays through every state of section 6.3. One JSONL file per endpoint, one message per line, exactly as the endpoint sent it. `tools/replay.py` serves those files on local WebSocket ports with the original timing from `t_ms`, loops or stops at the end, and accepts `--speed`. `tools/record.py` records live endpoints into the same format.

Every frontend feature must be demonstrated on the replay before it is called done.

## 11. Performance

- 1920 by 1080 at 60 fps on an RTX 4070 Laptop GPU that also runs CARLA, and at 30 fps on integrated graphics.
- 50 objects, 20 map polylines of 200 points, 150 trajectory points, without a frame drop.
- No allocation per frame for objects: reuse mesh instances by `id`.
- Page load under 2 s from a LAN server, meshes included. Meshes total under 3 MB as `.glb`.
- Runs 8 hours without a memory increase.

## 12. Weekly milestones

Work runs from 2026-09-28 to 2026-10-30. Each week ends with something that runs. A 30 minute review on Friday fixes the plan for the next week. The tracking issue mirrors this table as a task list.

| Week     | Dates          | Deliverable                                                                                                                                                                                    | Owner         |
| -------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| W0       | 09-22 to 09-26 | repository, JSON Schema v1, a generated recording of the kill route from tools/synth.py, replay.py. A bench recording joins it in W5                                                           | AWF side      |
| W1       | 09-28 to 10-02 | frontend skeleton with Vite, TypeScript and three.js. Connects to the replay. Chase camera. Road plane, map lanes and a box ego move. `hello.schema` is compared                               | MulticoreWare |
| W2       | 10-05 to 10-09 | meshes. `.glb` conversion, class to mesh, interpolation by `id`, fade in and out, dark matte material and shadow, CC BY-SA credit                                                              | MulticoreWare |
| W3       | 10-12 to 10-16 | perception layers and status panel. Cyan lanes, green trajectory, lead distance label, speed and limit, gap, steering and pedal, latency line. Alert state                                     | MulticoreWare |
| W4       | 10-19 to 10-23 | remaining states. Connecting, Stack lost, Takeover, Stopped. Amber frame, ghosting, camera PiP `<iframe>` and `c`, theme `t`, URL configuration. The whole recording plays through every state | MulticoreWare |
| W2 to W4 | in parallel    | VisionPilot adapter in `vision_pilot`. CARLA and Safety Island adapters here                                                                                                                   | AWF side      |
| W5       | 10-26 to 10-30 | bench integration. Live VisionPilot on the board and live adapters on the CARLA host. Kill route end to end. 60 fps next to CARLA. Camera and color values tuned on the booth monitor          | both          |

## 13. Out of scope

- Any drawing on top of the camera image. The camera PiP is the raw stream.
- Ground truth objects from the simulator.
- An event timeline or replay controls on the booth page.
- Mouse orbit on the booth page.
- Pedestrian and cyclist detection from VisionPilot (it has no such output). The meshes are included for other stacks.
- Sound.
- Authentication on the WebSocket endpoints. The bench is a closed LAN.

## 14. Acceptance

If all of these hold, the work is complete:

1. `npm run build` and `npm test` pass in CI, and pre-commit is clean.
2. The recorded kill run replays through Connecting, Driving, Alert, Stack lost, Takeover and Stopped with the appearance in section 6, in both themes.
3. The live bench run in W5 shows the same with VisionPilot on the board and CARLA on the host. It runs at 60 fps at 1080p while CARLA renders on the same GPU.
4. Every endpoint's messages pass the JSON Schema in `schema/v1/`.
5. The page runs from `python3 -m http.server 8070 -d dist` with `config.json` only.
6. Every commit is signed off (DCO) and the repository contains no text in a language other than English.

## 15. Appendix: the CES 2027 adapters

For reference, not for MulticoreWare to build.

VisionPilot (`stack`): a WebSocket server in the VisionPilot process, next to the existing WebRTC stream in `modules/visualization/`, reusing Boost.Beast and nlohmann/json that are already linked. It sends `objects`, `trajectory`, `alerts` and `status`. VisionPilot perceives no lane lines, only its planned path, so it sends no `lanes`. It does not know who controls the car, so it sends no `control`. AutoSpeed boxes go to the ground through the homography with the Occupancy view's rule. `class` is `car` or `truck` from the same width heuristic, and a nearest-neighbor tracker gives each box a stable `id`. The trajectory is the path polynomial sampled every meter to the end of AutoSteer's waypoints, 150 m at most. `pts` is empty for a frame whose fit failed or covers less than 60 % of the waypoints. `alerts` come from `Plan::warnings`. `FCW` and `AEB` are `critical` with target `lead`. VisionPilot sets `FCW` for planned braking from -3 to -5 m/s², so the page drops it and shows its own warning (section 6.3). `LLDW` and `RLDW` are `info` with target `trajectory`. The page shows them as lane departure warnings (section 6.3). `status.stages` come from the per-frame latency fields. VisionPilot has no flag yet that streams the camera without its HUD. A vehicle without CARLA needs one for the PiP.

CARLA (`vehicle`, `map`): a Python client on the CARLA host that never ticks the world. It reads the ego actor's transform, velocity and acceleration once per simulation step, so `ego` goes out at the simulation rate of 10 Hz. It builds the lane boundaries from the OpenDRIVE map once and sends the part within 200 m of the ego. The camera PiP on the bench shows CARLA's own camera topic, `/carla/hero/main_cam/image`, as an MJPEG stream from `web_video_server` in a container on the CARLA host (`adapters/carla/camera/`). The board's VisionPilot then encodes no video, so its 80 ms frame deadline under the S-CORE launch manager is not affected.

Safety Island (`supervisor`): a ROS 2 node on the CARLA host on DDS domain 1. Domain 2 exists only inside the board and cannot be observed from outside. The node watches `/control/trajectory_follower/control_cmd`, which carries the Cortex-R52 command after the board's bridge, and applies the arbiter's rule: the Safety Island has control while its last command is at most 0.5 s old. It sends `control`, `status` and `alerts`, and it is the only source of `control`. The `hello.name` is `Safety Island`, `device` is `Cortex-R52`.
