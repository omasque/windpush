# Aircon controller: technical reference
Section: Technical

Code: `/opt/windpush/controller/controller.py`. The rules are written out at the top of that file. Log: `/var/log/windpush.log`.

## What it reads and writes

| Entity | Use |
| `climate.ac_0` | The unit. Mode is set by the rest, sleep, start and power-cut rules; fan by the fan rule |
| `cover.<room>_damper` | Vent position, the main thing it writes |
| `input_number.room_target_<room>` | The temperature wanted in each room. Never sent to the AirTouch |
| `climate.<room>` temperature | Read only. A change made at the AirTouch is copied to the room target |
| `input_select.room_intent_<room>` | The last real press of that room's button |
| `input_boolean.aircon_boost` | The Boost button |
| `input_boolean.aircon_asleep` | On while asleep or resting. Switching it off ends that |
| `input_boolean.aircon_smart_control` | The Smart control switch |
| `sensor.aircon_controller` | What the panel shows |

## Numbers

| Setting | Value | Meaning |
| BAND | 0.5° | This close to its temperature, a room gets the minimum |
| DUCT | Main 5%, Bedroom 2 15% | Added at every level for rooms further down the duct |
| TOP | 100% | The most a vent opens, day or night, cooling or heating |
| HEAT_PAST, HEAT_WAKE, HEAT_NAP | 0.3°, 0.5°, 0.3° | Heating: sleep once every room has got this far past its temperature, wake once one is this far under, and sleep early if the compressor has cut out with every room this close |
| LEAD_FAR, LEAD_NEAR | 2°, 1° | Heating: how far over the rooms the unit itself aims while one is well short, and once within 0.5°. Level once every room is HEAT_PAST over. Never above 27°, the most this Daikin takes on heat |
| WELL | 0.85° | Heating: how far short counts as well short, so Shared Rooms opens past 50% and the unit aims higher. The usual dip after a restart is less than this |
| BLAST_OVER, BLAST_RISE, BLAST_STEP | 1.5°, 0.5° in 15 min, 20% a minute | When a room goes to 100%, and how fast |
| GIVE_AT | 0.1° | On Boost, a bedroom this close eases off |
| BOOST_OFF, BOOST_HOLD | 0.5°, 15 min | When Boost turns itself off |
| FALL_STEP, ROOM_EVERY, EASE_EVERY | 5%, 5 min, 2 min | Easing down normally, and after Boost |
| WARM_LOOK, SETTLE | 5.5 min, 15 min | Warming is judged over this long; after easing down, a vent stays put this long unless its room warms |
| HOVER_EVERY, HOVER_STEP | 5 min, 5% | Over by more than 0.5° and not cooling: a bit more |
| COLD, REOPEN | 1°, 0.3° | Down to REST_OPEN at any time this far under; opens again this far over |
| REST_OPEN | 5% | The least a room that is on ever gets. Never 0%, which the AirTouch and the wall button show as off |
| SLEEP_OVER | 0.3° | No rest or sleep while a room is this far over |
| REST_BACK, REST_ANY | 0.5°, 0.5° | Resting on fan, back to Cool: any room this far over |
| PAST_MAX, NONE_SHORT | 0.5°, 0.2° | Heating: also sleep once any room is this far over and none is more than this short |
| AUTO_HEAT, AUTO_COOL, AUTO_REST | 21°, 23°, 1 hour | Context auto: starts on heat at or below, cool at or above, fan between; heat not needed for this long above 21° goes to fan |
| REST_OFF, REST_FAN | 0.4°, 0° | Resting: unit off when every room has been this far under for 10 minutes; fan again once a room is this far under |
| SLEEP_MIN, COMPRESSOR_MIN | 10, 15 min | Shortest time resting or asleep, and running |
| SPILL_TOTAL, SPILL_QUIET | 80, 50 | The least the four vents add up to, normally and on fan only at Quiet |
| CLOSE_FAST, FALL_FAST | 20% a minute, 0.3° in 5 min | Closing once a room is at its temperature; a room dropping this fast closes 10% a minute |
| FAN_BEHIND | 0.3° | Rooms this far over on average and not coming down: fan up a step |
| FAN_CAN | Low 80, Medium 110, High 160 | The most fan for the vents added up |
| FAN_GAP, FAN_PERSON, FAN_LAG | 5 min, 5 min, 90 s | Between fan changes (twice this to climb if rooms are level); a person's pick; how late Home Assistant may report ours |
| HOT, CHILLY, REARM | 27°, 18°, 0.5° | Context auto goes to cool or heat. Plain Heat or Cool turns off at the wrong one |
| POWER_GAP | 6 hours | A longer gap isn't treated as a power cut |

## Switches

Files in `/etc/windpush`: `live2` (send commands at all), `close-cold`, `sleep`, `start`. Move one away and restart the service to turn that rule off. Its memory is in `/var/lib/windpush`.

## Changing it

1. Edit the file.
2. Run `python3 test_controller.py` in the same folder. It must print ALL_RULES_PASS. It takes about two minutes and uses a pretend house.
3. `systemctl restart windpush`, then read the log for a few minutes.

## Known limits

- The lowest safe airflow for this unit isn't known. The tested low point with the compressor is 80 in total. The AirTouch's own spill setting is still there as a safety net.
- Heat, Dry, the 18° start and the power-cut rule have been tested in simulation only, as of 22 December 2026.
- A restart of the server alone looks like a power cut. If someone turns the unit off during that minute or two, it comes back on.
- While the unit is asleep, an Off from the AirTouch app or Apple Home can't be told apart from being asleep.
