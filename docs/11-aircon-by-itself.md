# Aircon: what it does by itself
Section: Aircon

Our own controller checks the house every minute. The AirTouch only moves the vents to the positions it is told. The numbers below are for cooling. Heating is the same the other way round, unless it says so.

## Vents

- A room within half a degree of its temperature gets a little air: 10%, or 15% for the main bedroom and 25% for Bedroom 2, which are further down the duct.
- A warmer room opens more, all the way to 100% if it is far enough off. There is no maximum by day or night, heating or cooling.
- Bedroom vents open 10% every 5 minutes. Bedroom 2 opens 15% at a time, because it is furthest down the duct.
- While the unit is cooling or heating, Shared Rooms takes the air the bedrooms don't need. On a quiet fan, every room gets a little instead.
- As a room cools, its vent eases down 5% every 5 minutes. It waits if the room starts warming again. Once the room reaches its temperature, the vent closes much faster, 20% a minute.
- A room switched back on goes straight to its proper level, wherever its vent was left.
- If a vent moves without our controller, it is put back within about 10 seconds.

## When a room is far too warm

If a room is 1.5° over, or is over and gained half a degree in 15 minutes, its vent opens to 100% within a few minutes and the fan goes to High. Rooms that are only a little warm open 5% more every 5 minutes until they start to cool.

## Boost

**Boost** on the Aircon page does that for the whole house.

- A bedroom that reaches its temperature eases off, so Shared Rooms gets more air.
- Boost turns itself off once Shared Rooms has stayed half a degree under its temperature for 15 minutes.
- When Boost goes off, by itself or because you pressed it, vents come down 5% every 2 minutes.

## When rooms are cool enough

- While cooling, a bedroom under its temperature goes down to 5%, as long as no room is 1° or more over.
- If nothing needs cooling, the unit goes to **Fan only on Quiet**. It goes back to Cool, still on Quiet, when any room is half a degree over. That takes at least 10 minutes.
- If you choose Fan yourself, it stays on Fan and never starts cooling.
- If every room stays 0.4° or more under for 10 minutes, the unit turns off. The fan comes back once a room is back up to its temperature. If you turn the fan on yourself, it stays on.
- On Heat the unit goes to **sleep** once every room is 0.3° over its temperature, or once any room is half a degree over and none is more than 0.2° short. While one room is short it stays on. If the unit's compressor cuts out when rooms are within 0.3°, it sleeps then too, so it doesn't blow cool air. It wakes when any room is 0.5° under, starting on a Quiet fan. The same goes if you switch on Heat in a warm house: it sleeps after 15 minutes. Switch it on again and it stays on until a room is short.
- On Fan and Dry it sleeps too, and wakes when a room is 1° off its temperature. Dry sleeps only when every room is 1° under.
- Pressing **Turn off** always turns it off properly.

Example: everything is set to 24°. At 23.9° everywhere the unit goes to a quiet fan. When any room reaches 24.5°, it cools again. If every room sits at 23.6° or lower for 10 minutes, it turns off.

## Fan

The aim is the set temperature at the lowest fan speed that will hold it.

- The fan goes up one step only while rooms are over their temperature and not coming down.
- It comes down a step at a time, every 5 minutes, once rooms are close.
- High is kept for a room that is far too warm, for Boost, or when rooms keep warming on Medium.
- If you pick a speed yourself, it is kept for 5 minutes, then moves one step at a time.
- It never runs faster than the open vents can carry.

## Context auto

This is the only mode that changes between heating and cooling. Fan sits in the middle.

| When | It goes to |
|---|---|
| You start it at 21° or below | Heat |
| You start it between 21.1° and 22.9° | Fan |
| You start it at 23° or above | Cool |
| On fan, and any room is half a degree over | Cool |
| On cool, and no room needs it | Fan on Quiet, then off if every room is 0.4° under |
| The house average falls to 18° | Heat |
| The house average reaches 27° | Cool |
| Heat hasn't been needed for an hour and the house is above 21° | Fan |

- Between 18° and your room settings it rests. It never starts heating there.
- Rooms go to their usual temperatures for heating or cooling when it changes over. A room you switched off stays off.
- Choosing any other mode, on the panel or at the AirTouch, ends Context auto, and that mode stays.

## Very hot or cold days in plain Heat or Cool

If you leave it on Heat and the house reaches **27°**, the unit turns off. The same goes for Cool at **18°**. If it is already off, it stays off.

## Power cuts

Nothing in the house runs in a power cut, including the aircon and our server. When the power returns and the server has started, the controller puts the unit back in the mode it was in. If it was off before the cut, it stays off.

## Heating

Vents open on the same scale as for cooling, with no maximum. A room 1.5° or more short opens to 100% with the fan on High until it catches up. Shared Rooms opens to 80% only when it is about 0.9° or more short and the other rooms are nearly shut, and eases back once it is within 0.5°. The fan goes by the rooms that are still short, and drops to Quiet and the vents ease back as rooms get close.

The unit has its own temperature sensor, which reads warmer than the rooms. So while heating we aim it 2° above the warmest room setting, then 1° above once rooms are close, then level with it once they are there. That slows it down so rooms settle at their setting instead of shooting past it. The panel shows the temperature you asked for. The AirTouch screen shows the higher one.

A bedroom 0.3° over its temperature goes down to 5%. Once Shared Rooms is warm enough too, the spare air goes to the bedrooms that are still short, so one room doesn't get hot while another stays cold.

## Using the AirTouch screen

- Switching a room on or off there counts as pressing it on our panel, once it has stayed that way for 20 seconds. If we had already switched the room off, pressing on and then straight off again there means it stays off.
- Changing a room's temperature there changes it on our panel too, within a minute.

## Switching all of this off

On the Aircon page, set **Smart control** to Off. The unit then runs exactly as set, and the vents stay where they are.
