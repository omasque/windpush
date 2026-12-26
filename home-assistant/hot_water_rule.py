#!/usr/bin/env python3
"""The hot water rule and its watchdog (owner, 24 Dec 2026: "very vital and always needs to be looping back and checking"). Run to install.

What failed on 24 Dec: the kick (off 20 s, on) ran while the Emerald link was frozen. The add-on only sends "on" if it believes the tank is
off, and it still believed "on", so the tank stayed off from 1:42 am. Now every off and on is confirmed, the link is reconnected when it goes
quiet, and a tank that is off is switched back on every 2 minutes unless someone turned it off from the panel or Home Assistant.

Late boosts, evening of 24 Dec: (1) quiet read last_reported, which Home Assistant's own 30 second polling resets, so it never fired: use
last_updated. The reading sat at 60 for 89 min and hid a shower. (2) On boost at 59 the tank often does not start by itself: it sat like that
from 5:18 to 8:26 pm because the kick waited for 58. An off and on at 59 does start it (seen 21 and 23 Dec, 8 am).

Boost less (owner, 25 Dec): Boost adds a 1.6 kW element that only makes 1 unit of heat for each unit of power; normal mode makes 4 to 5. Boosting later
(56 instead of 59) saves about 1%; using normal mode saves about half. The maker heats the tank to 60 daily against legionella by itself.
owner then asked for spare sun up to 70 and Boost after a quick drop of 3. Boost all the way back to 60 would cost most of the saving, so it stops at 52.
Night, 9 pm to 6:30 am (owner, 26 Dec): Boost only back to 45, so one more shower is always there, then normal mode has the tank at 60 by 6:30. The
heat pump is slower in cold air (6 degrees an hour measured at 14 outside; 3 at freezing is a guess until winter), so Boost carries on past 45, or
comes back, when normal mode would not make it. Not 40: a cold night would then need Boost again later anyway.
70 needs a working tempering valve at the taps, so it waits for input_boolean.hot_water_sun_70 (hot water page)."""
import sys, time; from ha import admin, req, ws
T = 'water_heater.hot_water_tank'; KEEP = 'input_boolean.hot_water_keep_on'; KICK = 'input_datetime.hot_water_last_kick'
mode = lambda m: {'action': 'water_heater.set_operation_mode', 'target': {'entity_id': T}, 'data': {'operation_mode': m}}
wait = lambda test, s: {'wait_template': '{{ %s }}' % test, 'timeout': {'seconds': s}, 'continue_on_timeout': True}
GAP = {'delay': 30}      # owner 24 Dec: the tank's cloud is slow both ways, so 30 seconds between any two commands, counted from when the first is confirmed
relink = [{'action': 'homeassistant.reload_config_entry', 'target': {'entity_id': T}}, {'delay': 5}, wait(f"states('{T}') not in ['unavailable','unknown']", 60), GAP]
is_ = lambda m: f"is_state('{T}','{m}')"
when = lambda test, seq: {'if': [{'condition': 'template', 'value_template': '{{ %s }}' % test}], 'then': seq}
to = lambda m: [mode(m), wait(is_(m), 60), when('not ' + is_(m), relink + [mode(m), wait(is_(m), 60)]), GAP]
kick = lambda m: [mode('off'), wait(is_('off'), 60), when('not ' + is_('off'), relink), GAP] + to(m) + [{'action': 'input_datetime.set_datetime', 'target': {'entity_id': KICK}, 'data': {'timestamp': '{{ now().timestamp() }}'}}]
opt = lambda test, seq: {'conditions': '{{ %s }}' % test, 'sequence': seq}
HOT70, SUN, QUICK = ('input_boolean.hot_water_' + x for x in ('sun_70', 'sun_run', 'quick_run')); HIGH, SPARE = 'input_number.hot_water_high', 'input_number.hot_water_spare'; TARGET = 'switch.hot_water_70'
flag = lambda e, on: {'action': f"input_boolean.turn_{'on' if on else 'off'}", 'target': {'entity_id': e}}
number = lambda e, v: {'action': 'input_number.set_value', 'target': {'entity_id': e}, 'data': {'value': '{{ %s }}' % v}}
degrees = lambda n: [{'action': f"switch.turn_{'on' if n == 70 else 'off'}", 'target': {'entity_id': TARGET}, 'continue_on_error': True}, wait(f"state_attr('{T}','temperature')|float(0) == {n}", 60), GAP]
stamp = {'action': 'input_datetime.set_datetime', 'target': {'entity_id': KICK}, 'data': {'timestamp': '{{ now().timestamp() }}'}}
boost_now = when('heating', to('performance') + [stamp]) | {'else': kick('performance')}      # already heating: change mode. Not heating: off and on.
MAIN = {'id': 'hot_water_auto_boost', 'alias': 'Hot water auto boost', 'mode': 'single', 'max_exceeded': 'silent',
  'description': 'owner 25 Dec: spare sun goes into the tank with Boost (to 70 if allowed on the panel), never on bought or battery power. A drop of 3 degrees within minutes, or 48, starts Boost until 52 (overnight 45, or more if needed to reach 60 by 6:30 am); normal mode does the rest, from 56 (59 with some spare sun). Watchdog: a tank found off is switched back on unless a person turned it off. Source: home-assistant/hot_water_rule.py',
  'triggers': [{'trigger': 'time_pattern', 'minutes': '/2'}], 'conditions': [],
  'variables': {'temp': "{{ state_attr('%s','current_temperature')|float(-1) }}" % T, 'target': "{{ state_attr('%s','temperature')|float(60) }}" % T, 'heating': "{{ state_attr('%s','is_heating') == true }}" % T,
     'mode_now': "{{ states('%s') }}" % T, 'keep': "{{ not is_state('%s','off') }}" % KEEP, 'hot70': "{{ is_state('%s','on') }}" % HOT70, 'sun': "{{ is_state('%s','on') }}" % SUN, 'quick': "{{ is_state('%s','on') }}" % QUICK,
     'quick_for': "{{ (now() - states['%s'].last_changed).total_seconds() / 60 }}" % QUICK,
     # W being sold, less anything the battery is giving, evened out over about 4 minutes so one cloud does not count. No live reading from the Envoy counts as none spare: the stand-in figures are up to 15 minutes old.
     'spare': "{{ (0.5 * [states('%s')|float(0), -3000]|max + 0.5 * ([[states('sensor.battery_power')|float(-9999), 0]|min - states('sensor.grid_power')|float(9999), -3000]|max if state_attr('sensor.home_solar_feed','live') == true else -3000))|round|int }}" % SPARE,
     # Follows the tank up at once and down slowly (6 degrees an hour), so only a shower or bath opens a gap of 3. Cooling by itself is half a degree an hour.
     'high': "{{ [temp|float, states('%s')|float(0) - 0.2]|max|round(1) if temp|float > 0 else states('%s')|float(0) }}" % (HIGH, HIGH), 'drop': "{{ (high|float - temp|float)|round(1) if temp|float > 0 else 0 }}",
     'quiet': "{{ (now() - states['%s'].last_updated).total_seconds() / 60 }}" % T, 'steady': "{{ (now() - states['%s'].last_changed).total_seconds() / 60 }}" % T,
     'left': "{{ ((390 - now().hour * 60 - now().minute) % 1440) / 60 }}", 'air': "{{ state_attr('weather.forecast_home','temperature')|float(5) }}",      # hours to 6:30 am; degrees outside
     'until': "{{ [57, [45, 60 - ([6, [3, 3 + 3 * air|float / 14]|max]|min) * left|float]|max]|min|round(1) if 0 < left|float <= 9.5 else 52 }}", 'low': "{{ until|float - 3 if 0 < left|float <= 9.5 else 48 }}",
     'kicked': "{{ (now().timestamp() - state_attr('%s','timestamp')|float(0)) / 60 }}" % KICK},
  'actions': [number(HIGH, 'high'), number(SPARE, '[[spare, -20000]|max, 20000]|min'), {'choose': [
     opt("keep and quiet > 30", relink),
     opt("keep and mode_now == 'off'", [flag(SUN, False), flag(QUICK, False)] + to('heat_pump')),
     opt("sun and (spare < 0 or temp >= (70 if hot70 else 60) or not hot70 and temp > 60)", [flag(SUN, False)] + degrees(60) + to('heat_pump')),
     opt("sun and hot70 and target <= 60 and temp >= 60 and kicked >= 15", [flag(SUN, False)] + to('heat_pump')),      # it would not take 70: plain top-ups to 60
     opt("not sun and target > 60", degrees(60)),
     opt("quick and temp >= until and quick_for >= 10", [flag(QUICK, False)] + when("mode_now == 'performance'", to('heat_pump'))['then']),
     opt("(quick and temp < until or sun and temp <= (67 if hot70 else 59)) and mode_now in ['eco','heat_pump'] and temp > 0 and kicked > 5", [boost_now]),      # the command was lost: try again
     opt("mode_now == 'performance' and temp >= 60 and not sun", to('heat_pump')),
     opt("mode_now != 'off' and not quick and temp > 0 and (temp <= low or temp <= 57 and drop >= 3) and (heating or kicked > 5)", [flag(SUN, False), flag(QUICK, True), number(HIGH, 'temp')] + [when("target > 60", degrees(60))] + [boost_now]),
     opt("mode_now != 'off' and not sun and not quick and spare >= 2300 and kicked > 20 and temp > 0 and temp <= (67 if hot70 else 59)", [flag(SUN, True), boost_now, when('hot70', degrees(70))]),      # Boost first: normal mode refuses more than 63 (seen 25 Dec)
     opt("sun and hot70 and mode_now == 'performance' and target <= 60", degrees(70)),
     opt("sun and target > 60 and mode_now == 'performance' and not heating and temp > 0 and temp <= 67 and steady > 3 and kicked > 5", kick('performance')),
     opt("mode_now == 'performance' and not heating and temp > 0 and temp <= 59 and steady > 3 and kicked > 20", kick('performance')),
     opt("mode_now in ['eco','heat_pump'] and not heating and steady > 3 and kicked > 20 and temp > 0 and temp <= (59 if spare >= 700 else 56)", kick('heat_pump'))]}]}
WANT = {'id': 'hot_water_wanted', 'alias': 'Hot water: remember if someone turned it off', 'mode': 'queued', 'description': 'A press on the panel counts; the boost rule itself does not. Off stays off until someone picks another mode.',
  'triggers': [{'trigger': 'event', 'event_type': 'call_service', 'event_data': {'domain': 'water_heater', 'service': 'set_operation_mode'}}],
  'conditions': [{'condition': 'template', 'value_template': '{{ trigger.event.context.user_id is not none }}'}],
  'actions': [{'action': "input_boolean.turn_{{ 'off' if trigger.event.data.service_data.operation_mode == 'off' else 'on' }}", 'target': {'entity_id': KEEP}}]}
if __name__ == '__main__':
    t = admin()
    if not any(s['entity_id'] == KEEP for s in req('/api/states', tok=t)):
        print(ws([{'type': 'input_boolean/create', 'name': 'Hot water keep on', 'icon': 'mdi:water-boiler'}], tok=t)); time.sleep(2); req('/api/services/input_boolean/turn_on', {'entity_id': KEEP}, t)
    have = {s['entity_id'] for s in req('/api/states', tok=t)}
    for e, n in ((HOT70, 'Hot water sun 70'), (SUN, 'Hot water sun run'), (QUICK, 'Hot water quick run')):
        if e not in have: print(ws([{'type': 'input_boolean/create', 'name': n, 'icon': 'mdi:water-boiler'}], tok=t))
    for e, n, lo, hi in ((HIGH, 'Hot water high', 0, 100), (SPARE, 'Hot water spare', -20000, 20000)):
        if e not in have: print(ws([{'type': 'input_number/create', 'name': n, 'min': lo, 'max': hi, 'step': .1, 'mode': 'box'}], tok=t))
    for a in (WANT, MAIN): print(a['id'], req('/api/config/automation/config/' + a['id'], a, t))
