<img src="images/wall.webp" alt="The WindPush wall panel in its dark look: clock, weather, aircon, power, hot water and sky tiles">

# WindPush

A wall panel and vent controller for a ducted aircon with an AirTouch 5, run through Home Assistant.

**This is one person's house, shared as it is.** Take it, fork it, change it, sell it. I'm not supporting it, updating it or taking requests, so issues are switched off.

The story behind it: [robhackney.com/software/windpush](https://robhackney.com/software/windpush/)

## What it does

- **Decides every vent once a minute** from each room's own sensor. The AirTouch only moves the vents where it is told.
- **Opens and closes gradually**, so one room isn't blasted while another swelters.
- **Rests when the house is right**, on a quiet fan or off, and comes back when a room needs it.
- **Listens to people.** A change on the panel, in Home Assistant or on the AirTouch counts as yours.
- **Hands everything back to the AirTouch** with one button.
- **Shows the rest of the house:** weather, solar, battery, hot water, camera, music and the night sky, for whatever you have in Home Assistant.

## Read this first

- It controls real heating and cooling equipment. Low airflow can harm a ducted unit. The limits here suit one Daikin and one set of ducts, not yours. **You use it at your own risk**, and your warranty is between you and your installer.
- Keep the AirTouch's own spill setting on as a safety net.
- It isn't an installer. Expect to edit files and read code. It has only ever run in one house, with an AirTouch 5, a Daikin and four zones. The public copy has had names, addresses and account details taken out, and only its rule tests have been run since.
- WindPush isn't made, approved or supported by AirTouch, Polyaire, Daikin or Home Assistant. Those names belong to their owners.

## What is here

| Folder | What it is |
|---|---|
| `controller/` | The vent controller and its tests, which run in a pretend house. Plain Python, no libraries |
| `panel/` | The wall and phone page. Plain HTML, CSS and JavaScript, no build step |
| `tablet-app/` | A small Android app that shows the page full screen and wakes it for people |
| `home-assistant/` | Helpers, the hand-back button, and examples for solar, hot water and Daikin details |
| `extras/` | Feeds for the sky and Victorian weather and warnings |
| `docs/` | How it behaves, every number it uses, and what we learned about the AirTouch 5 |

## Trying it

1. Add your AirTouch 5 to Home Assistant with its built-in integration.
2. Copy `home-assistant/windpush.yaml` into Home Assistant and change the rooms to yours. Do the same for `ROOMS`, `DUCT` and `DEFAULTS` in `controller/controller.py`, and the room list in `panel/app.js`.
3. Run the tests: `cd controller && python3 test_controller.py`. It takes a few minutes and should end with `ALL_RULES_PASS`. It is written for the four rooms here, so expect to adjust it.
4. Set `HA_URL` and `HA_TOKEN`, then run `python3 controller.py`. **It only watches and logs** until you create `/etc/windpush/live2`. Read the log for a day before you do.
5. Copy `panel/` into Home Assistant's `www/windpush` folder and open `/local/windpush/index.html`.

## Credits

Ideas and testing by Rob Hackney. Most of the code was written by Claude, Anthropic's AI. Fonts: Goldman, Unbounded and Sora (SIL Open Font Licence). Star data: d3-celestial by Olaf Frohn (BSD). Their licences are in `licences/`.

## Licence

[0BSD](LICENSE), for everything except the fonts and star data above. No conditions, no credit needed, no warranty.
