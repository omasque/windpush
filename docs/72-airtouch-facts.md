# AirTouch 5: what we learned
Section: Technical

Proved on the real system, 20 and 21 December 2026.

- A vent at 0% makes the AirTouch mark the room "off". At 5% or more it marks it on. So a room that is on is never sent 0%. The unit and other rooms aren't affected.
- Setting a room's temperature (`climate.set_temperature`) makes the AirTouch take over that vent and open it to 50% within about 30 seconds. Our system never does this.
- Vent commands sent while the unit is off were followed by the unit starting, twice. So nothing is sent to rooms while it is off.
- "Turn on AC when a zone is turned on" is on in the AirTouch. Switching a room on while the unit is off can start it.
- The wall tablet, the AirTouch and the unit all lose power in a cut. The battery backs up nothing (seen in the 22 December outage).
- Only one program can hold the connection on port 9005. That is Home Assistant.
- Stopping the AirTouch base service on the tablet also stops the console, and Home Assistant then loses the aircon.

## Installer settings changed on 20 December

- Internet access: off. Auto Off: off. Lock Zones to Temp Control: off.
- Bedroom 3 minimum vent: 10%.
- Spill zone: Shared Rooms, as it was.

## Why Bedroom 3 kept switching off

The first controller closed the vent to 0%, and the AirTouch treated that as switching the room off. Home Assistant rules then recorded "off" as what we wanted. Those rules are now off for good, and a closed room is tracked by our controller instead.
