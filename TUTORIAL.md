# Open Sky — tutorial

A guided first flight is built into the game. On the main menu, press
**Training**, then **Start training**. One step shows on screen at a time, and
it waits until you do the step. Finish all seven steps and you get 500 credits.

You can also read the steps here and fly them on your own from **Start flight**.

## Controls

| Key | Action |
| --- | --- |
| 1 – 9 | Throttle 10% – 90% (0 stops it) |
| W or ↑ / S or ↓ | Nose down / nose up |
| A or ← / D or → | Bank left / right |
| Q / E | Rudder left / right |
| , / . | Trim nose up / nose down |
| Space | Wheel brake (ground only) |
| R | Reverse thrust (ground only) |
| E | Get out of the aircraft, board your own again, or ride with another pilot |
| F | Reset the aircraft to the runway |
| C | Camera |
| M | Navigation chart |
| Esc | Pause |

On a phone, the same actions are on the touch buttons, with REV for reverse
thrust, BRAKE for the wheel brake and RESET to return to the runway. Flaps,
landing gear and boost were removed.

## The six training steps

1. **Full power** — press 8 for 80% throttle.
2. **Rotate at 52 kt** — hold S to raise the nose. The wheels leave the runway
   near 55 kt.
3. **Climb to 1,500 ft** — hold the climb with S, then tap W to hold the
   height.
4. **Turn 60°** — bank with D, watch the heading, then level with A.
5. **Approach** — press 4 for 40% power, then descend below 900 ft.
6. **Touchdown** — line up with a strip and let it settle.

## Landing well

The touchdown is graded in feet per minute of sink:

- under 180 fpm — greased
- under 400 fpm — smooth
- under 630 fpm — firm
- above that — hard, and past about 1,000 fpm the touchdown fails

One bounce is allowed. A large sideways slide on touchdown scrapes a wingtip.
Press F (or RESET on a phone) to return to the runway at once.

After a crash the aircraft stops where it hit, your pilot is thrown clear and
the ragdoll tumbles and settles on the ground. A short pause later the aircraft
respawns on the runway by itself. **F** or RESET still resets at once.

## Water

There is no wall at the waterline. If you land short, run off the end of a strip
or fly too low over the sea, you go straight into the water. A gentle arrival is
a splashdown: the aircraft floats, the speed bleeds off fast, and Space (or
BRAKE on a phone) brakes. A floatplane can taxi out and take off again. A fast,
banked or nose-down arrival is a ditching, and the pilot is thrown clear. The
aircraft respawns on the runway by itself; **F** or RESET resets at once.

## Online rooms

Every flight is online. **Servers** on the main menu lists eight public rooms,
ALPHA to HOTEL, each with ten seats. You can also create a private room with a
name and a password, or join one. Only pilots who type the same name and
password join the same room.

Your callsign in the room is set in **Settings**.

The rooms run on public MQTT brokers over secure WebSocket, so there is no
game server to deploy. The first broker is `wss://public.cloud.shiftr.io/mqtt`
on port 443, the standard HTTPS port. School and office proxies that allow only
standard HTTPS traffic let this broker through.

If that broker is blocked or down, the game tries other public brokers:
`wss://broker.hivemq.com:8884/mqtt`, `wss://broker.connectmq.com:8084/mqtt`,
`wss://broker.emqx.io:8084/mqtt` and `wss://demo.tbmq.io/mqtt`. A proxy that
blocks every WebSocket still stops the room. If the status says **NO SERVER**,
turn the proxy off, or ask the network staff to allow WebSocket traffic on port
443 to `public.cloud.shiftr.io`.

## Airports and walking

There are thirteen island strips in open water. Every island strip is a small
airport: a runway, a taxiway and apron, a terminal hall, a control tower,
hangars, a fuel farm, parked aircraft and a fence. Each island also has a sandy
beach, grass land with trees that match its theme, boulders, offshore rocks and
one landmark such as a lighthouse, a pier, a stone beacon or old ruins. The
main Open Sky airport and the three large international airports are also in
open water; the old city map is gone.

On the ground, press E to step out of your aircraft. Walk with WASD. Walk to
another pilot's aircraft in your online room and press E to ride in it. Press E
again to step out, but only when that pilot is stopped on the ground.

You can see the other pilots of your room. A pilot on foot shows as a walking
figure with a name tag over the head. When someone rides in your aircraft, you see
them beside you in the cabin, with their name tag, and the room line says
**ABOARD: name**.

## The fleet

**Hangar** on the main menu lists thirteen aircraft. Each one has its own 3D
shape, not only its own paint:

| Aircraft | Shape | Style |
| --- | --- | --- |
| Skyhawk 152 | low-wing trainer | start plane |
| Cub 65 | taildragger | short strips |
| Corsair 400 | high-wing tourer | fast cruiser |
| Barnstormer | biplane | low and slow |
| Aerobat 200 | short-wing aerobatic | rolls and loops |
| Seafarer 180 | floatplane | water landings |
| Sailplane S1 | long-wing glider | no engine |
| Meridian Jet | twin-engine jet | 10 seats |
| Skyliner 340 | airliner | 34 seats |
| Freighter C5 | four-engine cargo | high wing |
| Starfighter X | delta wing | very fast |
| Trijet 900 | three engines | long range |
| Concorde SST | supersonic delta | the top plane |

## Saved progress and cheating

Every saved value carries a signature. If someone opens the browser tools and
edits a saved number, such as credits or owned planes, the game sees the bad
signature. It deletes the edited value, uses the default instead and shows
**EDITED SAVE DATA WAS RESET TO DEFAULTS**.

To start again yourself, open **Settings** and press **Reset progress** twice.
This wipes credits, planes, rank, contracts and settings.

A check inside the page cannot stop every cheat. It does stop the common one:
changing saved numbers in the browser tools.

## During a flight

- The panel under the instruments shows the nearest strip, your distance to it
  and the wind.
- Your contract sits at the top left. Land at the named strip to get paid.
- Press M, or tap the minimap, for the chart of all the strips.
- Press Esc and **Main menu** to stop flying.
