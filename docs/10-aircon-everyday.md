# Aircon: everyday use
Section: Aircon

## On and off

The **Turn off** button on the Aircon tile switches off the unit and all four rooms. **Turn on** switches all four rooms on and picks the mode from the average temperature of the house:

| House | Starts in |
| 21° or below | Heat |
| 21.1° to 22.9° | Fan |
| 23° or above | Cool |

**Turn on** starts Context auto, so it keeps choosing between them from then on. If you turn it off, it stays off, whatever the temperature.

## Modes

Open the tile and choose:

- **Context auto**: moves between heat, fan and cool by itself. Fan is the middle. Details are in "Aircon: what it does by itself".
- **Cool**, **Heat** or **Fan**: stays in that mode. It rests when the rooms are right and carries on when they need it, but never swaps heating for cooling. Choosing one of these ends Context auto.
- **Dry**: only if you choose it. Nothing picks Dry by itself.

Switching to Cool sets every room to 24°. Switching to Heat sets Shared Rooms 21°, Main Bedroom 20°, Bedroom 2 19° and Bedroom 3 21°. That includes Fan to Cool. Going off and back on in the same mode keeps your room settings.

## Set every room

The − and + at the top set every room to the same temperature at once. Then you can change single rooms below it.

## Rooms

- **− and +** set the temperature you want in that room.
- **Room on / Room off** is blue when on and red when off, the same as the button on the wall. Turn a room on and it stays on. If it is already at its temperature, its vent rests at 5% instead of shutting, because the AirTouch calls a shut vent off. Pressing **+** on a room that is off turns it on too (when cooling, **−** does as well), as long as the aircon is running. Only a person turns a room off, and then it stays off.
- Pressing **Room on / Room off** switches one room. A room you switch off stays off until you switch it on, or press **Turn on** on the tile.
- A room with its vent 5% open has reached its temperature, so it is only getting a trickle of air.

## Usual temperatures

| Room | Cooling | Heating |
| Shared Rooms | 24° | 21° |
| Main Bedroom | 24° | 20° |
| Bedroom 2 | 24° | 19° |
| Bedroom 3 | 24° | 21° |

When the unit changes between heating and cooling, the rooms go to these numbers by themselves. Anything you change after that stays until the next change between the two.

## Boost

**Boost** opens every room to 100% with the fan on High, for a hot house. It turns itself off when the job is done. See "Aircon: what it does by itself".

## Changing a temperature on the AirTouch

That works too: the panel follows within a minute. The vent may jump to 50% for a few seconds before it is put back.

## Hand all control back to AirTouch

If something goes wrong with our controller and it can't be fixed, open **Settings** and press **Hand back** (tap twice to confirm). It works even if our server is down, because it runs inside Home Assistant.

- Our controller stops sending anything.
- Every room that is on in the panel is turned on at the AirTouch too. 
- Each room is given its temperature, and the AirTouch runs it on its own from then on.

To go back to our controller, press **Take control back** in the same place. The controller then starts fresh, so nothing the AirTouch did in the meantime is mistaken for a person's choice.

**The big dark number** on the front tile is the temperature in Shared Rooms, to one decimal. The light grey number beside it is what Shared Rooms is set to. **Rooms set** is the average of what each room is set to. The outside temperature is on the weather tile.
