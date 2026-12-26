#!/usr/bin/env python3
"""Aircon controller v2 (owner, Dec 2026). Rules as they stand after the 22 Dec optimisation pass; history is in git and the notes.

The unit is the authority. People change things on the wall panel, in Home Assistant or on the AirTouch. The AirTouch is only the hands:
it gets vent positions, never a room temperature (that makes it take the vent over). Room temperatures live in input_number.room_target_<room>.

Every minute (cool shown; heat is the mirror image unless it says otherwise):
  OFF     Unit off, unknown or auto: nothing is sent to rooms. An Off a person pressed stays off, except for the start rule.
  CURVE   Within BAND of its set point a room gets MIN_OPEN; warmer opens it, to 75 % by day, 50 % at night, cooling or heating.
          DUCT adds a little for rooms further down the duct. Shared Rooms takes the spare air so the four add up to SPILL_TOTAL,
          or SPILL_QUIET on a Quiet fan with no compressor.
  BLAST   Cooling and BLAST_OVER over, or BLAST_RISE up in 15 min: to 100 %, BLAST_STEP a minute, fan High. The Boost button does this to every room,
          but a bedroom within GIVE_AT of its set point eases off for Shared Rooms. Boost holds off the rest rule, and turns itself off
          once Shared Rooms has been BOOST_OFF past its set point for BOOST_HOLD without a break.
  HOVER   Over BAND and not cooling for 5 min: 5 % more; coming down: 5 % back.
  EASE    Cooling: a vent closes FALL_STEP every 5 min (every 2 min after Boost), and waits while its room is warming.
          At its set point it closes CLOSE_FAST a minute instead, and STEP a minute if it is dropping fast. Having eased down it
          does not open again for SETTLE unless the room warms or is over BAND, so it does not see-saw.
  COLD    Cooling or heating: a bedroom under its set point goes down to REST_OPEN while the house is settled; in any mode when COLD under. Never 0 %: that reads as "off" at the AirTouch and the wall button.
  REST    Cooling and nothing needs air: fan only on Quiet. Back to cool, on Quiet, once every
          room is REST_BACK over or one is REST_ANY over (10 min apart); the same after a person picks Fan in a house that was cooler than that.
          Fan chosen over our Cool twice within 45 min: stays on Fan until a person chooses Cool. Unit off only when
          every room has been REST_OFF under for 10 min; fan again once one is back at its set point (REST_FAN). Other modes: the unit sleeps, and wakes COLD past.
          Heat: asleep once every room has reached HEAT_PAST over (and is within REOPEN of it), never while one is short; awake once any room is HEAT_WAKE under. The same for heat
          a person switches on; switched on again from that sleep it stays until a room is short again.
  BALANCE Heating: a bedroom HEAT_PAST over goes down to REST_OPEN. Once Shared Rooms is there too, the spare air goes to the bedrooms that are not, not to Shared.
  AUTO    Context auto (owner 24 Dec) is the only mode that changes mode. Start: 21 or below heat, 23 or above cool, fan between. Then fan is the middle:
          rooms creep up -> cool; house at CHILLY -> heat; HOT -> cool; heat not needed for an hour above 21 -> fan. Never dry. A mode a person picks ends it.
          Plain Heat, Cool and Fan stay as set and only rest. Heat at HOT, or Cool at CHILLY, turns the unit off.
  DEFAULTS  A person's switch into cool or heat from another mode resets the room temperatures to DEFAULTS.
  POWER   After a power cut a unit that came back off returns to the mode it was in.
  FAN     As low as will hold the temperature. One level up per 5-10 min only while rooms are over and not coming down, one down once close, and comes down before vents close. A fan a person picks is kept FAN_PERSON, then
          moves one step at a time. Never more than the vents can carry.
  FOLLOW  A room set past the unit's own temperature takes the unit with it. Heating, the unit aims 2 over the rooms, 1 once close and level once there, so it slows down rather than cutting out.
  SYNC    A room switched, or its temperature changed, at the AirTouch counts as a person's, and the panel follows.
  BACK ON A room switched back on goes straight to its proper level.
  JUMPS   A vent moved without us goes back within 10 s, at most 3 times in 10 min. Open vents are re-sent every 10 min.

Dry run unless /etc/windpush/live2 exists. Sends nothing while Smart control is off. --once runs a single tick.
Tests: python3 test_controller.py. Log: /var/log/windpush.log"""
import os, sys, json, time, math, datetime
from ha import admin, req

UNIT = 'climate.ac_0'
ROOMS = ['shared_rooms', 'main_bedroom', 'bedroom_2', 'bedroom_3']
SET = 24.0                 # used only if a room's target can't be read (the owner's default)
TARGET = 'input_number.room_target_'     # each room's wanted temperature. Ours: never sent to the AirTouch
SMART = 'input_boolean.aircon_smart_control'   # the Smart control switch on the wall panel
ALL = ROOMS
RECENT = []
BAND = 0.5                 # within this of the set point a room wants minimum air
REST_OPEN = 5              # owner 20 and 24 Dec: a room that is on NEVER goes to 0 %. The AirTouch and the wall button (red light) call 0 % "off". Only a person turns a room off
MIN_OPEN = 10              # the floor, except under the cold rule (REST_OPEN): at 0 % the AirTouch marks the zone off, at 10 % on again (tested live 21 Dec, unit unaffected)
COLD = 1.0                 # this far below its set point a room gets no air at all (cool and fan only)
CLOSE_COLD = os.path.exists('/etc/windpush/close-cold')
PRESS = 'input_select.room_intent_'   # holds the last press of each room's on/off button
CLOSED_FILE = '/var/lib/windpush/closed-cold.json'   # rooms this rule closed, so a room a person turned off is never reopened
MAX_OPEN = 50              # the normal top at night-time rules
PRIORITY_FALL, PRIORITY_BACK, PRIORITY_PER = 0.2, 10, 80   # hot room down 0.2 in 10 min -> +10 %; +8 % per 0.1 degree past half a degree
PRIORITY_OVER, PRIORITY_NEAR, PRIORITY_CAP = 2.0, 1.0, 30   # a room 2+ over: rooms under 1 over hold at most 30 % so the air goes where it is needed
COOL_DAY_MAX = 75          # owner 21 Dec 6 pm: by day, cooling, any room may open to 75 on its own curve (was 50)

def normal_top(heating=None):
    heating = MODE_NOW['mode'] == 'heat' if heating is None else heating
    return TOP      # owner 24 Dec: no maximums. The curve decides: wide open while far off, down to a trickle as the room gets there
NIGHT_MAX = 50             # every vent's normal top, 10 pm to 7 am
SPILL_QUIET = 50           # the same on fan only at Quiet: no compressor, so less air has to go somewhere (owner 23 Dec: Shared was at 75 % while under)
def spill_total(): return SPILL_QUIET if MODE_NOW['mode'] == 'fan_only' and fan_state().get('last') == 'diffuse' else SPILL_TOTAL
SPILL_TOTAL = 80           # the four vents ADDED UP, as they ran all night 20-21 Dec: 50 + 10 + 10 + 10. Not one vent
HOLD = 0.2                 # a vent closes a step only this far past the point where it opened, so a wobbling reading moves nothing
PLAN = {}                  # the latest aims, for the panel
STEP = 10                  # one step per tick
TICK = 60
WATCH = 10
SENT = {}                  # where we last put each vent
COUNTERED = {}             # when we put a vent back, per room
TOKEN_LIFE = 20 * 60       # seconds before logging in to Home Assistant again (its tokens die at 30 min)
ON_MODES = ('cool', 'heat', 'fan_only', 'dry')       # 'auto' is left alone: the unit then picks heat or cool itself
LIVE = os.path.exists('/etc/windpush/live2')  # its own flag: create only when you say go
LOG = '/var/log/windpush.log'

def log(*a):
    line = time.strftime('%F %T ') + ' '.join(str(x) for x in a)
    print(line, flush=True)
    try: open(LOG, 'a').write(line + '\n')
    except OSError: pass

DAY_PER_STEP, NIGHT_PER_STEP = 0.08, 0.5      # degrees over the band for each extra 10 %. By day 1 degree over now gets 75 (was 50: owner 21 Dec 6:15 pm, rewrite for real heat)

# owner 21 Dec: when a bedroom just isn't coming down, unrestrict it in steps. Cool or fan only. Each step needs the room still that far
# over, its vent already at the step's starting point, and that for the whole wait. Back to normal once within HOT_CLEAR.
#            from %    to %   over   wait (s)   outside at least   or room this far over instead
DAY_STEPS   = []          # by day the 75 top and the hover test cover it (owner 21 Dec 6 pm)
NIGHT_STEPS = [(10,      50,   1.5,   30 * 60,   24,                None),          # a hot night: still 1.5 over after 30 min and 24 or more outside
               (50,      70,   1.5,   45 * 60,   27,                2.5)]           # a very hot night: 45 min more at 50, and 27 outside or 2.5 over
HEAT_DAY_STEPS = HEAT_NIGHT_STEPS = []      # heating uses the normal curve (owner 23 Dec). The old 30 and 40 % night steps held Shared Rooms below its proper opening
HOT_CLEAR, HEAT_CLEAR = 0.1, 0.25    # owner 21 Dec 6:10 pm: a hot ladder lets go only within 0.1 of the set point (was 0.5); heating unchanged, no overshoot
HOLD_TO = 0.5                        # cooling: a vent keeps its opening until its room is this close (heating: HEAT_CLEAR)
HEAT_STEP, HEAT_EVERY = 5, 10 * 60    # heating past the normal limit: 5 % every 10 minutes
MODE_NOW = {'mode': None}
OUTSIDE = 'weather.forecast_home'
def STRUGGLE_RESET(): LEVEL.clear(); ROSE.clear(); save_level()
RATE_WINDOW = 20 * 60
HIST = {}                           # room -> [(time, temp)] for the last RATE_WINDOW
TOP = 100                           # owner 21 Dec 6:45 pm: 100 % is really only what the ducts give; hold it while a hot room is not coming down
# Hover test (owner 21 Dec 6 pm): once a room's vent has reached its hot-ladder top, every HOVER_EVERY check whether it is cooling.
# Level or warming (less than HOVER_DROP down in that time): HOVER_STEP more, up to TOP. Coming down: HOVER_STEP back, the same rate.
HOVER_FILE = '/var/lib/windpush/hover.json'
try: HOVER = json.load(open(HOVER_FILE))   # room -> {'t': last check, 'temp': temperature then, 'extra': % above the ladder top}
except Exception: HOVER = {}
HOVER_EVERY, HOVER_STEP, HOVER_DROP = 300, 5, 0.1

def hover(r, x, limit, unit):
    """The extra opening this room has earned past its ladder top, after this tick's check."""
    now = time.time(); h = HOVER.setdefault(r, {'t': now, 'temp': x['temp'], 'extra': 0})      # the first check is HOVER_EVERY after this
    if x['cur'] < limit + h['extra']: h.update(t=now, temp=x['temp']); return h['extra']      # still climbing to it: start the clock there
    if now - h['t'] < HOVER_EVERY: return h['extra']
    drop = round((x['temp'] - h['temp']) if unit == 'heat' else (h['temp'] - x['temp']), 2)
    old = h['extra']
    if drop < HOVER_DROP and limit + old < TOP: h['extra'] = min(TOP - limit, old + HOVER_STEP)
    elif drop >= HOVER_DROP and old > 0: h['extra'] = max(0, old - HOVER_STEP)
    if h['extra'] != old: log(r, f"{'hovering' if drop < HOVER_DROP else 'coming down'} ({drop:+.1f} in {int((now - h['t']) / 60)} min): {limit + old}% -> {limit + h['extra']}%"); RECENT.append(f"{time.strftime('%H:%M')} {r} {'hovering, vent up' if drop < HOVER_DROP else 'coming down, vent back'} to {limit + h['extra']}%")
    h.update(t=now, temp=x['temp']); return h['extra']

def remember(rooms):
    """Each room's temperature over the last RATE_WINDOW, for "is it warming or coming down"."""
    now = time.time()
    for r, x in rooms.items(): HIST[r] = [p for p in HIST.get(r, []) if now - p[0] <= RATE_WINDOW] + [(now, x['temp'])]

def warming(r):
    h = [p for p in HIST.get(r, []) if time.time() - p[0] <= WARM_LOOK]
    return len(h) > 1 and abs(h[-1][1] - h[0][1]) >= 0.1 and (h[-1][1] > h[0][1]) != (MODE_NOW['mode'] == 'heat')

LEVEL_FILE = '/var/lib/windpush/level.json'   # kept on disk, so a restart does not make a hot room wait all over again
try: LEVEL = json.load(open(LEVEL_FILE))
except Exception: LEVEL = {}          # room -> {'side': day/night, 'lvl': steps passed, 'since': when the next step's conditions started}
def save_level():
    try: json.dump(LEVEL, open(LEVEL_FILE, 'w'))
    except Exception: pass

def outside(tok):
    try: return float(get(f'/api/states/{OUTSIDE}', tok)['attributes'].get('temperature'))
    except Exception: return None

def unrestricted(r, over, cur, unit, out):
    """The vent limit this room has earned on a hot day or night, or None for the normal rules."""
    side = 'night' if night() else 'day'; s = LEVEL.get(r); heat = unit == 'heat'
    clear = HEAT_CLEAR if heat else HOT_CLEAR; ok_mode = unit in ('cool', 'fan_only', 'heat')
    if not ok_mode or over <= clear or (s and (s['side'] != side or s.get('heat') != heat)):
        if s and s['lvl']: log(r, 'back to the normal vent limits'); RECENT.append(f"{time.strftime('%H:%M')} {r} back to normal limits")
        LEVEL.pop(r, None); s = None
        if not ok_mode or over <= clear: return None
    s = LEVEL.setdefault(r, {'side': side, 'heat': heat, 'lvl': 0, 'since': None})
    steps = (HEAT_NIGHT_STEPS if heat else NIGHT_STEPS) if side == 'night' else (HEAT_DAY_STEPS if heat else DAY_STEPS)
    if s['lvl'] < len(steps):
        start, to, need, wait, out_lim, alt = steps[s['lvl']]
        far = out_lim is None or (out is not None and (out <= out_lim if heat else out >= out_lim)) or (alt is not None and over >= alt)
        hot = far
        if over >= need and cur >= start and hot:
            s['since'] = s['since'] or time.time()
            if time.time() - s['since'] >= wait:
                s['lvl'] += 1; s['since'] = None
                why = f"{over:.1f} {'under' if heat else 'over'} for {wait // 60} min" + (f", {out:.0f} outside" if out is not None else '')
                w = 'cold' if heat else 'hot'; log(r, f'{"very " if s["lvl"] > 1 or side == "day" else ""}{w} {side}: {why}, may open to {to}%'); RECENT.append(f"{time.strftime('%H:%M')} {r} {w} {side}, may open to {to}%")
        else: s['since'] = None
    return steps[min(s['lvl'], len(steps)) - 1][1] if s['lvl'] and steps else None      # no day steps now: a stored day level just means the normal rules

def aim(temp, want=SET, heating=False, top=None):
    """Damper aim for a room at this temperature. Heating opens for a cold room; cooling and fan open for a warm one.
    By day a room 1 degree over reaches the 50 % top; at night it takes twice the gap, and the night rule caps bedrooms anyway."""
    over = round((want - temp) if heating else (temp - want), 2)
    if over <= BAND: return MIN_OPEN
    per = NIGHT_PER_STEP if night() else DAY_PER_STEP
    if not heating and not night() and not top and over >= FAST_OVER: top = TOP      # owner 21 Dec 6:45 pm: 1.5+ over by day, cooling -> straight on to 100 (10 % every 2 min)
    return min(TOP, MIN_OPEN + STEP * math.ceil(round((over - BAND) / per, 6)))

HOT_STEP, HOT_EVERY = 5, 5 * 60     # above 50 % (at night above 20 %): 5 % at a time, at most every 5 minutes (owner 21 Dec: "get to that 75 very gradually")
FELL = {}
SETTLE = 15 * 60                    # after easing down, a bedroom's vent does not open again for this long unless it warms or is over BAND
GIVE_AT = 0.1                       # owner 22 Dec: on Boost, a bedroom within 0.1 of its set point eases off (5 % / 5 min) so Shared Rooms, in the sun, gets the air
EASE_EVERY, EASE_FOR, WARM_LOOK = 120, 45 * 60, 330   # owner 22 Dec 9:35 pm: Boost turned off -> 5 % every 2 min until each vent is at its normal aim
BOOST = {'on': False}               # owner 22 Dec: the Boost button - every room ramps to 100 and the fan to High until it is turned off
BLAST = set()                       # owner 22 Dec 3:30 pm: rooms far over (or warming fast) ramp straight to 100, BLAST_STEP a minute (not in one go: duct pressure)
BLAST_OVER, BLAST_RISE, BLAST_STEP = 1.5, 0.5, 20   # degrees over / degrees risen in 15 min while over (owner 22 Dec: "outpacing us by .5 every 15 mins") / % per minute
FALL_STEP = 5                       # cooling and the room is coming down: 5 % less every ROOM_EVERY
ROSE = {}                           # room -> when it last went up above 50 %

FAST_OVER, FAST_STEP, FAST_EVERY = 1.5, 10, 120   # cooling, 1.5+ degrees over: past the normal limit 10 % every 2 minutes (owner 21 Dec 5:50 pm, lowered from 2.0 at 6:15 pm)
OVER = {}                                       # room -> degrees past its set point this tick, for move()

ROOM_STEP, ROOM_EVERY = 10, 5 * 60   # owner 21 Dec 6:50 pm: cooling, bedrooms climb 10 % every 5 minutes
SHARED_JUMP = 2.0                    # ...and Shared Rooms 2+ over goes straight to its aim

CLOSE_FAST, FALL_FAST = 20, 0.3     # owner 23 Dec: Bedroom 2 was under its set point with the vent still at 90 %
def close_step(r):
    """How much a vent may close this minute, or None for the slow ease-down: quickly once its room is there, briskly if it is dropping fast."""
    h = [p for p in HIST.get(r, []) if time.time() - p[0] <= WARM_LOOK]
    if OVER.get(r, 1) <= (-HEAT_PAST if MODE_NOW['mode'] == 'heat' else 0): return CLOSE_FAST
    return STEP if len(h) > 1 and (h[0][1] - h[-1][1]) * (-1 if MODE_NOW['mode'] == 'heat' else 1) >= FALL_FAST else None

def move(cur, target, r=None):
    if cur is None: return None
    if target < cur and r is not None and close_step(r): FELL[r] = time.time(); return max(target, cur - close_step(r))
    if r in BLAST and target > cur: return min(target, cur + BLAST_STEP)
    if target > cur >= MIN_OPEN and r not in (None, 'shared_rooms') and time.time() - FELL.get(r, 0) < SETTLE and OVER.get(r, 0) <= BAND and not warming(r): return cur   # just came down and still fine: stay (Main see-sawed 49 times on 22 Dec)
    if target > cur and MODE_NOW['mode'] == 'cool' and r is not None:
        if r == 'shared_rooms':
            if OVER.get(r, 0) >= SHARED_JUMP and not night(): ROSE[r] = time.time(); return target
        else:
            if time.time() - ROSE.get(r, 0) < ROOM_EVERY: return cur
            ROSE[r] = time.time(); return min(target, cur + max(ROOM_STEP, DUCT.get(r, 0)))      # Bedroom 2, furthest down the duct, opens 15 at a time
    if target > cur and MODE_NOW['mode'] == 'heat' and r == 'shared_rooms': return min(target, cur + STEP)      # taking the spare air
    if target > cur and cur >= normal_top():        # past the normal limit: slowly, and slower still when heating
        step, every = (HEAT_STEP, HEAT_EVERY) if MODE_NOW['mode'] == 'heat' else (FAST_STEP, FAST_EVERY) if OVER.get(r, 0) >= FAST_OVER else (HOT_STEP, HOT_EVERY)
        if time.time() - ROSE.get(r, 0) < every: return cur
        ROSE[r] = time.time(); return min(target, cur + step)
    if target > cur: return min(target, cur + STEP, max(cur, normal_top()) if target > normal_top() else target)
    if target < cur and MODE_NOW['mode'] == 'heat' and r == 'shared_rooms': return max(target, cur - STEP)
    if target < cur and MODE_NOW['mode'] in ('cool', 'heat') and r is not None:   # day and night   # owner 21 Dec 9:35 pm: back within 0.5, ease down 10 % every 5 min
        if time.time() - FELL.get(r, 0) < (EASE_EVERY if BOOST.get('ease') else ROOM_EVERY) - 5: return cur
        if not BOOST.get('ease') and warming(r): return cur   # owner 21 Dec 11 pm: still warming -> stop easing off, hover (22 Dec: over the last 5 min; 20 min held Shared at 100 while it fell)
        FELL[r] = time.time(); return max(target, cur - FALL_STEP)
    if target < cur: return max(target, cur - STEP)
    return cur

def closed(new=None, held=None):
    """Rooms the cold rule has closed. Pass sets to store them; held = rooms a person opened again while cold."""
    try: d = json.load(open(CLOSED_FILE)); d = d if isinstance(d, dict) else {'closed': d, 'held': []}
    except (OSError, ValueError): d = {'closed': [], 'held': []}
    if new is not None or held is not None:
        d = {'closed': sorted(d['closed'] if new is None else new), 'held': sorted(d['held'] if held is None else held)}
        os.makedirs(os.path.dirname(CLOSED_FILE), exist_ok=True)
        with open(CLOSED_FILE + '.new', 'w') as f: json.dump(d, f)
        os.replace(CLOSED_FILE + '.new', CLOSED_FILE)
    return set(d['closed'])

def held():
    try: return set(json.load(open(CLOSED_FILE)).get('held', []))
    except (OSError, ValueError, AttributeError): return set()

def settled(overs, limit=1.0):
    """Nothing needs air: at least one room is under its set point and none is `limit` or more above it (owner, 21 Dec: "23 something", "24.9")."""
    return bool(overs) and min(overs) < 0 and max(overs) < limit

def beyond(temp, want, mode):
    """Degrees this room still needs: above its set point on cool or fan, below it on heat. Minus means it has had enough."""
    return round(want - temp if mode == 'heat' else temp - want, 2)

def cold(temp, want, unit, was_closed, easy):
    """Should this room get no air? Under its set point while the house is settled, or COLD under it at any time. Reopens at REOPEN above, so it can't flap."""
    over = beyond(temp, want, unit)
    if unit == 'heat': return CLOSE_COLD and over <= -HEAT_PAST + (REOPEN - 0.01 if was_closed else 0)      # warm enough for the unit to sleep: the air goes to the others
    if unit == 'fan_only': return CLOSE_COLD and over <= -COLD + (REOPEN if was_closed else 0)      # no cold air to keep out: everyone shares a little, only a really cool room closes
    return CLOSE_COLD and unit in ON_MODES and (over < (-BAND if unit == 'dry' else REOPEN) if was_closed else over <= -COLD or easy and over < 0)

LAST = {}                  # each room's last good wanted temperature

def wanted(r, tok):
    """The room's wanted temperature, from the panel."""
    try: v = float(get(f'/api/states/{TARGET}{r}', tok)['state'])
    except ValueError: v = 0                            # 'unavailable' or 'unknown' while Home Assistant restarts
    if 10 <= v <= 35: LAST[r] = v
    return LAST.get(r, SET)

SLEEP = os.path.exists('/etc/windpush/sleep')
REOPEN = 0.3               # a closed room gets air again this far above its set point
REST_AGAIN = 0.7           # after waking, no room may be more than this above before it may sleep again, so it can't go on and off
REST_BACK, REST_ANY = 0.5, 0.5   # owner 22 Dec 10:45 pm: on fan (ours or a person's), every room this far over -> Cool on Quiet; or any one room REST_ANY over
def crept(overs): return bool(overs) and (min(overs) >= REST_BACK or max(overs) >= REST_ANY)
REST_OFF, REST_FAN = 0.4, 0.0   # owner 23 Dec 5:25 pm: resting on fan, off once every room is this far under for SLEEP_MIN without a break (was 1.5: it blew on at 22.7); fan again once one is back at its set point
HEAT_NAP = 0.3
HEAT_PAST, HEAT_WAKE = 0.3, 0.5   # owner 24 Dec: asleep once every room is 0.3 over (at 0.0 it averaged 22.7 of 23 and started every 28 min), awake once one is 0.5 under
PAST_MAX, NONE_SHORT = 0.5, 0.2      # heating: stop once a room is this far over, if no room is more than NONE_SHORT short
WELL = 0.85                       # heating: this far short is 'well short' (vent past 50, unit 2 over). A room still drops ~0.3 after a restart, and that dip swung the vent 50-80-50 all night
SLEEP_OVER = 0.3        # owner 21 Dec 11 pm: hover, don't overshoot - a room 0.3+ over still needs air, so no sleep (Bedroom 2 rose 0.7 in 15 min asleep at 0.5 over)
SLEEP_MIN = {'fan_only': 600}      # seconds the unit stays on, or asleep, before this rule may change it
COMPRESSOR_MIN = 900               # the same on cool, heat and dry: the compressor should not start and stop often
ASLEEP = 'input_boolean.aircon_asleep'    # on only while asleep; anything that switches it off ends the sleep with the unit left off
SLEEP_FILE = '/var/lib/windpush/sleep.json'

def note(new=None):
    if new is not None:
        os.makedirs(os.path.dirname(SLEEP_FILE), exist_ok=True)
        with open(SLEEP_FILE + '.new', 'w') as f: json.dump(new, f)
        os.replace(SLEEP_FILE + '.new', SLEEP_FILE)
    try: return json.load(open(SLEEP_FILE))
    except (OSError, ValueError): return {}

def service(path, data, tok):
    res = req('/api/services/' + path, data, tok)
    if not isinstance(res, list): raise RuntimeError(f'{path} refused: {str(res)[:80]}')

AUTO = 'input_boolean.aircon_context_auto'   # owner 24 Dec: only this mode moves the unit between heat, fan and cool. Plain Heat, Cool and Fan stay as set
AUTO_FILE = '/var/lib/windpush/auto.json'    # {'on', 'unit': the mode we last sent, 'prev': the one before it, 'at', 'stamp': when the button last changed}
AUTO_HEAT, AUTO_COOL = 21.0, 23.0               # owner 20 Dec: "21 or below start in heat, 21.1-22.9 fan, 23 or above cool"
AUTO_REST = 3600                                # heat asleep this long with the house above AUTO_HEAT: the weather has taken over, so fan
def auto(**new):
    try: f = json.load(open(AUTO_FILE))
    except (OSError, ValueError): f = {}
    if new:
        f.update(new); os.makedirs(os.path.dirname(AUTO_FILE), exist_ok=True)
        with open(AUTO_FILE + '.new', 'w') as o: json.dump(f, o)
        os.replace(AUTO_FILE + '.new', AUTO_FILE)
    return f
def sent(mode):
    """Every unit mode this program sends is noted here, so that any other change is a person's."""
    f = auto()
    if f.get('unit') != mode: auto(prev=f.get('unit'), unit=mode, at=time.time())

def set_unit(mode, tok):
    """Set the unit's mode and see it happen. Raises if it never does, so the rule that asked tries again next minute."""
    sent(mode); service('climate/set_hvac_mode', {'entity_id': UNIT, 'hvac_mode': mode}, tok)
    for _ in range(15):
        if get(f'/api/states/{UNIT}', tok)['state'] == mode: return
        time.sleep(2)
    raise RuntimeError(f'the unit did not go to {mode}')

DONE = set()      # heating: rooms that reached HEAT_PAST over and are still within REOPEN of it. They peak at different times, so waiting for all at once overheats Shared Rooms
COMP = {'idle': False}
def compressor_idle(tok):
    """Heating: has the unit's compressor cut out? It isn't reported, so this follows its own sensor: off 2 over its set point, on again 1 under (seen twice on 23 Dec)."""
    a = get(f'/api/states/{UNIT}', tok)['attributes']; t, s = a.get('current_temperature'), a.get('temperature')
    if t is not None and s is not None: COMP['idle'] = t >= s + 2 or COMP['idle'] and t > s - 1
    return COMP['idle']

def warm_enough(over):
    for r, o in over.items(): (DONE.add if o <= -HEAT_PAST else DONE.discard if o >= -HEAT_PAST + REOPEN - 0.01 else id)(r)
    if min(over.values()) <= -PAST_MAX and max(over.values()) <= NONE_SHORT: return True      # owner 24 Dec: no more than about half a degree over
    return DONE >= set(over) or COMP['idle'] and max(over.values()) <= HEAT_NAP      # all there, or as good as and the compressor has cut out: stop rather than blow cool air

def sleep_rule(tok, unit):
    """Returns True if the unit was just put to sleep, so no damper is moved in the same minute."""
    n, now = note(), time.time()
    mode = n.get('mode') or unit
    def gap(r):
        a = get(f'/api/states/climate.{r}', tok)['attributes']
        return None if a.get('current_temperature') is None else -beyond(float(a['current_temperature']), wanted(r, tok), mode)
    if n.get('resting'):                       # owner 22 Dec 12:20 am: settled on cool -> fan only, Quiet, instead of off
        if unit not in ('fan_only', 'off'):   # a person picked another mode: theirs
            service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok); note({'seen': unit, 'since': now, 'keep': True}); log('rest ended: a person chose', unit); return False
        if unit == 'fan_only' and now - n['since'] >= 90 and get(f'/api/states/{ASLEEP}', tok)['state'] != 'on':      # Fan pressed while resting on fan: theirs, so it stays on Fan
            note({'seen': unit, 'since': now, 'keep': True}); log('rest ended: a person chose fan'); return False
        shut = closed() if CLOSE_COLD else set()
        here = [r for r in n['rooms'] if get(f'/api/states/climate.{r}', tok)['state'] in ON_MODES or r in shut] or n['rooms']      # a room switched off since then no longer counts
        left = {r: -99 if g is None else g for r, g in ((r, gap(r)) for r in here)}; least = min(left.values())      # how far under its set point the warmest room is
        if BOOST['on'] and LIVE and (unit == 'fan_only' or n.get('cold_off')):
            if auto().get('on') and (indoor(tok) or 99) <= AUTO_HEAT: go_to('heat', tok, 'Boost pressed'); return True      # Boost in a cold house warms it
            set_unit(n['mode'], tok); note({'seen': n['mode'], 'since': now, 'woke': True}); service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok); log('rest over: Boost pressed, unit back to', n['mode']); return False
        if unit == 'off' and n.get('cold_off') and get(f'/api/states/{ASLEEP}', tok)['state'] == 'on':   # off because every room went under REST_OFF: fan again once the house warms
            if least <= REST_FAN and now - n['since'] >= SLEEP_MIN['fan_only'] and LIVE:
                set_unit('fan_only', tok); service('climate/set_fan_mode', {'entity_id': UNIT, 'fan_mode': 'diffuse'}, tok); fan_mark('diffuse'); note({**n, 'cold_off': False, 'under': None, 'since': now})
                log('rest: house warming again - fan only on Quiet'); RECENT.append(f"{time.strftime('%H:%M')} fan only, Quiet: house warming again")
            return True
        if unit == 'off':                     # a person turned it off: stays off
            service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok); note({'seen': 'off', 'since': now}); log('rest ended: a person turned the unit off'); return False
        if n.get('cold_off') and now - n['since'] >= 90:      # we turned it off and a person turned the fan on: theirs
            service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok); note({'seen': unit, 'since': now, 'keep': True}); log('rest ended: a person turned the fan on'); return False
        under = round(least, 2) >= REST_OFF
        if under != bool(n.get('under')): n = note({**n, 'under': now if under else None})
        if under and now - n['under'] >= SLEEP_MIN['fan_only'] and LIVE:         # the whole house under and staying there: now off
            sent('off'); service('climate/set_hvac_mode', {'entity_id': UNIT, 'hvac_mode': 'off'}, tok); note({**n, 'cold_off': True, 'since': now})
            log(f'rest: every room {REST_OFF} under its set point - unit off'); RECENT.append(f"{time.strftime('%H:%M')} unit off, every room {REST_OFF}° under"); return True
        warm = list(left) if crept([-g for g in left.values() if g > -99]) else []   # owner 22 Dec: back to cool once a room goes past its set point (24)
        if warm and now - n['since'] >= SLEEP_MIN.get('fan_only', 600) and LIVE:
            set_unit(n['mode'], tok); fan_mark('diffuse'); note({'seen': n['mode'], 'since': now, 'woke': True}); service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok)
            log('rest over: rooms have crept up, unit back to', n['mode'], 'on Quiet'); RECENT.append(f"{time.strftime('%H:%M')} back to cooling on Quiet, rooms crept up"); return False
        return False
    if unit == 'off':
        if not n.get('mode'):
            if n.get('seen') != 'off': note({'seen': 'off', 'since': now})
            return False
        if get(f'/api/states/{ASLEEP}', tok)['state'] != 'on':
            note({'seen': 'off', 'since': now}); log('sleep ended: a person turned the unit off'); return False
        shut = closed() if CLOSE_COLD else set()         # a room switched off since then no longer counts
        here = [r for r in n['rooms'] if get(f'/api/states/climate.{r}', tok)['state'] in ON_MODES or r in shut and get(f'/api/states/{PRESS}{r}', tok)['state'] != 'off']
        warm = [r for r in here if (gap(r) if gap(r) is not None else 99) <= (0 if mode == 'dry' else -HEAT_WAKE if mode == 'heat' else -COLD)]
        if not BOOST['on'] and (not warm or now - n['since'] < SLEEP_MIN.get(mode, COMPRESSOR_MIN)): return False
        warm = warm or ['Boost']
        if get(f'/api/states/{ASLEEP}', tok)['state'] != 'on' or not LIVE: return False        # still asleep at the moment of sending?
        set_unit(n['mode'], tok)
        if mode == 'heat': COMP['idle'] = False; service('climate/set_fan_mode', {'entity_id': UNIT, 'fan_mode': 'diffuse'}, tok); fan_mark('diffuse')      # start on Quiet while it warms up
        note({'seen': n['mode'], 'since': now, 'woke': True, 'armed': True}); service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok)
        log('awake:', warm[0], 'needs air again, unit back to', n['mode']); RECENT.append(f"{time.strftime('%H:%M')} unit woke, {warm[0]} needs air again"); return False
    if unit not in ON_MODES + ('auto',): return False
    if n.get('mode'):
        if now - n['since'] < 90: return False                          # the off command is still taking effect
        service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok); log('woken by a person')
        n = note({'seen': unit, 'since': now, 'keep': True, 'insist': True})
    elif n.get('seen') != unit: n = note({'seen': unit, 'since': now, 'keep': n.get('seen') is not None})     # a person turned it on, or chose another mode: theirs until the house has needed air again
    if unit == 'auto': return False
    mine = closed() if CLOSE_COLD else set()
    rooms = [r for r in ALL if r in mine or get(f'/api/states/climate.{r}', tok)['state'] in ON_MODES]
    gaps = [gap(r) for r in rooms]
    # Shared Rooms is where the air goes, so once it is under too and nobody is hot, there is nothing left to blow on.
    over = {r: -g for r, g in zip(rooms, gaps) if g is not None}; sink = [over['shared_rooms']] if 'shared_rooms' in over else list(over.values())
    rest = bool(over) and (max(over.values()) <= -COLD if unit == 'dry' else settled(over.values(), min(SLEEP_OVER, REST_AGAIN if n.get('woke') else COLD)) and max(sink) < 0)
    if unit == 'heat': compressor_idle(tok); rest = bool(over) and warm_enough(over)
    if not rooms or None in gaps or not rest:
        if n.get('keep') and gaps and None not in gaps: note({**n, 'keep': False})
        return False
    # owner 23 Dec 8:25 pm: heat a person switched on sleeps too once no room needs it, unless they woke it from that sleep
    keep = n.get('keep') and (unit != 'heat' or n.get('insist'))
    if BOOST['on'] or keep or held() & set(rooms) or (now - n['since'] < SLEEP_MIN.get(unit, COMPRESSOR_MIN) and not (unit == 'heat' and COMP['idle'])) or not LIVE: return False      # heat with the compressor already off: no point blowing on
    note({'seen': 'off', 'since': now, 'mode': unit, 'rooms': rooms})
    try:
        service('input_boolean/turn_on', {'entity_id': ASLEEP}, tok)
        if unit == 'cool':
            note({'seen': 'fan_only', 'since': now, 'mode': unit, 'rooms': rooms, 'resting': True})
            sent('fan_only'); service('climate/set_hvac_mode', {'entity_id': UNIT, 'hvac_mode': 'fan_only'}, tok); service('climate/set_fan_mode', {'entity_id': UNIT, 'fan_mode': 'diffuse'}, tok); fan_mark('diffuse')
            log('resting: no room needs cooling - fan only on Quiet'); RECENT.append(f"{time.strftime('%H:%M')} fan only, Quiet: no room needs cooling"); return True
        sent('off'); service('climate/set_hvac_mode', {'entity_id': UNIT, 'hvac_mode': 'off'}, tok)
    except Exception:
        note(n); raise
    log('asleep: no room needs air, unit was on', unit); RECENT.append(f"{time.strftime('%H:%M')} unit asleep, no room needs air"); return True

def get(path, tok):
    """A state from HA; a bad or empty reply raises, so the tick is skipped rather than acting on junk."""
    r = req(path, None, tok)
    if not isinstance(r, dict) or 'state' not in r:
        raise RuntimeError(f'bad reply from HA for {path}: {str(r)[:80]}')
    return r

def publish(tok, unit, smart):
    """What the wall panel shows on the aircon tile. Never allowed to stop the control loop."""
    try:
        rooms = {r: get(f'/api/states/climate.{r}', tok)['attributes'] for r in ALL}; shut = closed() if CLOSE_COLD else set()
        req('/api/states/sensor.aircon_controller', {'state': ('live' if LIVE else 'dry run') if smart else 'off', 'attributes': {
            'friendly_name': 'Aircon controller', 'smart': smart, 'live': LIVE, 'yielding_until': None, 'mode': unit, 'unit': unit,
            'rooms': {r: a.get('current_temperature') for r, a in rooms.items()},
            'setpoints': {r: wanted(r, tok) for r in ALL},
            'dampers': {r: get(f'/api/states/cover.{r}_damper', tok)['attributes'].get('current_position') for r in ALL},
            'targets': {r: PLAN.get(r, 'n/a') for r in ALL}, 'night': night(),
            'start': [CHILLY, HOT] if START else None, 'auto': bool(auto().get('on')), 'set_mode': note().get('mode') or unit, 'asleep': bool(SLEEP and note().get('mode')), 'closed_cold': sorted(shut), 'cold': COLD if CLOSE_COLD else None, 'band': BAND, 'step': STEP, 'min_open': MIN_OPEN, 'max_open': normal_top(unit == 'heat'), 'boost': BOOST['on'], 'unit_set': UNIT_AT.get('set'), 'unit_for': UNIT_AT.get('for'), 'recent': RECENT[-6:], 'updated': time.strftime('%H:%M', time.localtime())}}, tok)
    except Exception as e:
        log('status not published', str(e)[:120])

START = os.path.exists('/etc/windpush/start')
HOT, CHILLY, REARM = 27.0, 18.0, 0.5
DEFAULTS = {'cool': dict.fromkeys(ALL, SET), 'heat': {'shared_rooms': 21.0, 'main_bedroom': 20.0, 'bedroom_2': 19.0, 'bedroom_3': 21.0}}      # owner, 20 Dec
SIDE_FILE = '/var/lib/windpush/side.json'        # which set of defaults the rooms were last given

def own_set(now, tok):
    """The unit's own set point follows the same defaults, or cooling could be left aiming for 21. Never a room's."""
    service('climate/set_temperature', {'entity_id': UNIT, 'temperature': max(DEFAULTS[now].values())}, tok)

def side(tok, unit, force=False):
    if unit not in ON_MODES or not LIVE or note().get('resting'): return
    try: saved = json.load(open(SIDE_FILE)); was = saved.get('mode', saved.get('side'))
    except (OSError, ValueError, AttributeError): was = None
    if was == unit and not force: return
    now = 'heat' if unit == 'heat' else 'cool'
    if unit in ('cool', 'heat') and was or force:          # owner, 21 Dec: every switch into cool or heat, e.g. fan to cool, resets the rooms
        for r in ALL: service('input_number/set_value', {'entity_id': TARGET + r, 'value': DEFAULTS[now][r]}, tok)
        if not force: own_set(now, tok)
        log('rooms set to the', 'heating' if now == 'heat' else 'cooling', 'defaults'); RECENT.append(f"{time.strftime('%H:%M')} rooms set to the {'heating' if now == 'heat' else 'cooling'} defaults")
    os.makedirs(os.path.dirname(SIDE_FILE), exist_ok=True)
    with open(SIDE_FILE + '.new', 'w') as f: json.dump({'mode': unit}, f)
    os.replace(SIDE_FILE + '.new', SIDE_FILE)
START_FILE = '/var/lib/windpush/start.json'      # which lines are ready to fire

def indoor(tok):
    """The house average, or None with too few readings to speak for the house."""
    t = [get(f'/api/states/climate.{r}', tok)['attributes'].get('current_temperature') for r in ALL]; t = [float(x) for x in t if x is not None]
    return round(sum(t) / len(t), 2) if len(t) >= 3 else None

def go_to(mode, tok, why):
    """Context auto moves the unit. 'fan_only' is the resting state: fan on Quiet, off once every room is under, cool when the rooms creep up."""
    now = time.time()
    if mode == 'fan_only':
        try: heating = json.load(open(SIDE_FILE)).get('mode') == 'heat'
        except (OSError, ValueError, AttributeError): heating = False
        if heating: side(tok, 'cool', force=True); own_set('cool', tok)      # or fan would call 21.5 too warm and start cooling
        service('input_boolean/turn_on', {'entity_id': ASLEEP}, tok); note({'seen': mode, 'since': now, 'mode': 'cool', 'rooms': ALL, 'resting': True})
        set_unit(mode, tok); service('climate/set_fan_mode', {'entity_id': UNIT, 'fan_mode': 'diffuse'}, tok); fan_mark('diffuse')
    else:
        note({'seen': mode, 'since': now}); side(tok, mode, force=True); set_unit(mode, tok); service('input_boolean/turn_off', {'entity_id': ASLEEP}, tok); own_set(mode, tok)
    for r in ALL:      # the panel's main Turn off switches every room off as well, so bring them back, except any room a person pressed off
        if get(f'/api/states/climate.{r}', tok)['state'] == 'off' and get(f'/api/states/{PRESS}{r}', tok)['state'] != 'off':
            service('climate/set_hvac_mode', {'entity_id': f'climate.{r}', 'hvac_mode': 'fan_only'}, tok)
    log(f'context auto: {why}, unit to {mode}'); RECENT.append(f"{time.strftime('%H:%M')} Context auto: {why}, unit to {'fan' if mode == 'fan_only' else mode}")

def auto_rule(tok, unit):
    """owner 24 Dec: Context auto. Starts by the house (AUTO_HEAT, AUTO_COOL), then fan is the middle: to cool as rooms creep up (resting rule),
    to heat at CHILLY and cool at HOT (start rule), and from heat back to fan once the weather has taken over. A mode a person picks anywhere ends it."""
    b = get(f'/api/states/{AUTO}', tok) if unit in ON_MODES + ('off', 'auto') else {'state': '?'}; f = auto(); stamp = b.get('last_changed')
    if b['state'] == 'off':
        if f.get('on'): auto(on=False)
        return False
    if b['state'] != 'on' or not LIVE: return False
    expected = unit == f.get('unit') or unit == f.get('prev') and time.time() - f.get('at', 0) < 600      # our last command may still be on its way
    if not f.get('on') or not expected and stamp != f.get('stamp'):      # just pressed (or Off and on again between two looks)
        house = indoor(tok)
        if house is None: return False
        go_to('heat' if house <= AUTO_HEAT else 'cool' if house >= AUTO_COOL else 'fan_only', tok, f'house {house:.1f}'); auto(on=True, stamp=stamp); return True
    if not expected:
        service('input_boolean/turn_off', {'entity_id': AUTO}, tok); auto(on=False); log('context auto ended: a person chose', unit); RECENT.append(f"{time.strftime('%H:%M')} Context auto off: {MODE_WORD.get(unit, unit)} was chosen"); return False
    n = note()
    if unit == 'off' and n.get('mode') == 'heat' and time.time() - n['since'] >= AUTO_REST and (indoor(tok) or 0) > AUTO_HEAT: go_to('fan_only', tok, 'warm enough without heating'); return True
    return False
MODE_WORD = {'off': 'Off', 'cool': 'Cool', 'heat': 'Heat', 'fan_only': 'Fan', 'dry': 'Dry', 'auto': "the unit's own Auto"}

def start_rule(tok, unit):
    """HOT and CHILLY. In Context auto: cool, or heat. In plain Heat or Cool: the unit goes off at the wrong extreme. Otherwise nothing. True if something was sent."""
    house = indoor(tok)
    if house is None: return False
    try: d = json.load(open(START_FILE))
    except (OSError, ValueError): d = {'cool': False, 'heat': False}      # never fires on its very first look at the house
    old = dict(d)
    if house <= HOT - REARM: d['cool'] = True
    if house >= CHILLY + REARM: d['heat'] = True
    n = note(); now = 'asleep' if unit == 'off' and n.get('mode') and get(f'/api/states/{ASLEEP}', tok)['state'] == 'on' else unit
    if now in ON_MODES + ('off', 'auto', 'asleep'):
        if old.get('unit') not in (None, now) and now != 'asleep' and not (old['unit'] == 'asleep' and n.get('woke')):      # a person changed the unit:
            if house > HOT - REARM: d['cool'] = False           # this close to a line, what they chose stands
            if house < CHILLY + REARM: d['heat'] = False
        d['unit'] = now
    mode = 'cool' if house >= HOT else 'heat' if house <= CHILLY else None
    d['count'] = old.get('count', 0) + 1 if mode and d[mode] else 0
    go = mode and d[mode] and d['count'] >= 3 and LIVE; on = auto().get('on')
    if go and unit == mode: d[mode] = False; go = False; d['count'] = 0      # already doing it
    if go: go = unit in ON_MODES + ('off', 'auto') if on else unit == {'cool': 'heat', 'heat': 'cool'}[mode]
    if go: d[mode] = False; d['count'] = 0; d['unit'] = mode if on else 'off'
    if go and on: go_to(mode, tok, f'house reached {house:.1f}')
    elif go: set_unit('off', tok); note({'seen': 'off', 'since': time.time()}); log(f'house reached {house} on {unit}: unit off'); RECENT.append(f"{time.strftime('%H:%M')} house reached {house:.1f}° on {unit}, unit off")
    if d != old:
        with open(START_FILE + '.new', 'w') as f: json.dump(d, f)
        os.replace(START_FILE + '.new', START_FILE)
    return bool(go)

WAS_SMART = {'on': None}
REASSERT = {}          # room -> when we last sent its vent position (owner 21 Dec: Shared Rooms starved after a hand-back test)
REASSERT_EVERY = 600   # an unchanged open vent is sent again this often: a zone the AirTouch took over (it does when given a room
                       # temperature, e.g. by Hand back) keeps reporting our old % while it runs the zone itself; a position takes it back
STALL = {}             # room -> [since, temp]: a room over its set point that keeps warming
STALL_TIME, STALL_RISE = 1800, 0.5

BOOST_OFF, BOOST_HOLD = 0.5, 15 * 60   # owner 22 Dec: half a degree under, held for 15 min straight
LAST_UNIT = '/var/lib/windpush/last_unit.json'
POWER_GAP = 6 * 3600      # a longer gap than this is not a power cut to carry on from
def uptime(): return float(open('/proc/uptime').read().split()[0])
def power_back(tok, unit):
    """After a power cut (this box just booted), a unit that came back off returns to the mode we last saw it in. Decided once, on the first
    good look at the unit within 30 min of boot. Off before the cut stays off. True if it was just turned on.
    ponytail: a reboot of this box alone looks the same, so an Off pressed during that minute or two would be undone."""
    if unit not in ON_MODES + ('off', 'auto'): return False                # no contact with the unit yet: decide later
    try: last = json.load(open(LAST_UNIT))
    except (OSError, ValueError): last = {}
    up, at = time.time() - uptime(), last.get('at', 0)
    back = unit == 'off' and LIVE and uptime() < 1800 and up - POWER_GAP < at < up and last.get('mode') in ON_MODES
    if back: set_unit(last['mode'], tok); log('power back: unit was on', last['mode'], 'before the cut - back on'); RECENT.append(f"{time.strftime('%H:%M')} power back, unit on {last['mode']} again")
    with open(LAST_UNIT + '.new', 'w') as f: json.dump({'mode': last['mode'] if back else unit, 'at': time.time()}, f)
    os.replace(LAST_UNIT + '.new', LAST_UNIT)
    return back

AT_FILE = '/var/lib/windpush/at_seen.json'
def at_sync(tok):
    """owner 22 Dec: fly-by-wire both ways. A room's set temperature changed at the AirTouch screen (we never send room temperatures,
    so any change there is a person's) becomes the panel's target for that room. Kept on disk, so a change made while this box
    was down (power cut, 22 Dec) is picked up when it comes back."""
    try: seen = json.load(open(AT_FILE))
    except (OSError, ValueError): seen = {}
    for r in ALL:
        v = get(f'/api/states/climate.{r}', tok)['attributes'].get('temperature')
        if v is None: continue
        if r in seen and seen[r] != v and LIVE:
            service('input_number/set_value', {'entity_id': TARGET + r, 'value': v}, tok)
            log(r, 'set to', v, 'at the AirTouch - panel target follows'); RECENT.append(f"{time.strftime('%H:%M')} {r} set to {v} at the AirTouch")
        seen[r] = v
    with open(AT_FILE + '.new', 'w') as f: json.dump(seen, f)
    os.replace(AT_FILE + '.new', AT_FILE)

def boost_rule(tok, unit):
    """Reads the Boost button. Turns it off once Shared Rooms has been BOOST_OFF past its set point for BOOST_HOLD without a break."""
    was = BOOST['on']
    try: BOOST['on'] = get('/api/states/input_boolean.aircon_boost', tok)['state'] == 'on'
    except RuntimeError: BOOST['on'] = False          # the button is missing: carry on without it
    if BOOST['on'] and unit in ('cool', 'heat') and LIVE:
        t = get('/api/states/climate.shared_rooms', tok)['attributes'].get('current_temperature')
        done = t is not None and beyond(float(t), wanted('shared_rooms', tok), unit) <= -BOOST_OFF
        BOOST['under'] = (BOOST.get('under') or time.time()) if done else None      # any reading back starts the clock again: flapping never counts
        if done and time.time() - BOOST['under'] >= BOOST_HOLD:
            service('input_boolean/turn_off', {'entity_id': 'input_boolean.aircon_boost'}, tok); BOOST['on'] = False
            log('boost off: Shared Rooms', t, 'held', BOOST_OFF, 'past its set point'); RECENT.append(f"{time.strftime('%H:%M')} boost off, Shared Rooms got there")
    else: BOOST['under'] = None
    if was and not BOOST['on']: BOOST['off_at'] = time.time()
    BOOST['ease'] = not BOOST['on'] and time.time() - BOOST.get('off_at', 0) < EASE_FOR

def tick(tok):
    unit = get(f'/api/states/{UNIT}', tok)['state']
    smart = get(f'/api/states/{SMART}', tok)['state'] == 'on'
    if smart and WAS_SMART['on'] is False:          # control is back (Smart control on again, or Take control back after a hand-back)
        closed(set(), set()); STRUGGLE_RESET(); REASSERT.clear()      # every vent sent again at once; whatever the AirTouch or a person did meanwhile was not a person reopening a room we closed
        log('control is back: closed and held rooms forgotten, starting fresh')
    WAS_SMART['on'] = smart
    if smart: boost_rule(tok, unit); at_sync(tok); wall_switches(tok, unit)
    if not smart or unit not in ON_MODES: PLAN.clear(); SEENON.clear()     # only changes seen while the unit runs count as presses
    if not smart or unit not in ON_MODES and not note().get('mode'): SENT.clear()      # old positions mean nothing after a break
    if not smart: log('Smart control is switched off on the panel - nothing sent')
    elif power_back(tok, unit): pass
    elif START and (auto_rule(tok, unit) or side(tok, unit) or start_rule(tok, unit)): pass
    elif SLEEP and sleep_rule(tok, unit): pass
    elif unit not in ON_MODES: log('unit is', unit, '- asleep' if SLEEP and note().get('mode') else '- nothing sent')
    else: dampers(tok, unit)
    publish(tok, unit, smart)

DUCT = {'main_bedroom': 5, 'bedroom_2': 15}   # owner 21 Dec 11:50 pm: rooms further down the duct run get this much more than Bedroom 3 at every level
                                                 # (Bed 3 10 -> Main 15 -> Bed 2 25), so they all scale together
def night(): return time.localtime().tm_hour >= 22 or time.localtime().tm_hour < 7

def person_fan():
    try: f = json.load(open(FAN_FILE))
    except Exception: return None
    return f.get('last') if time.time() < f.get('person_until', 0) else None

def plan(rooms, fixed=0):
    """Aims for the rooms we may move. Bedrooms get what their own temperature asks for; Shared Rooms takes the rest, up to MAX_OPEN."""
    spill = 'shared_rooms' in rooms
    out = {r: REST_OPEN if x['cold'] and spill else x['aim'] for r, x in rooms.items() if r != 'shared_rooms'}
    if not night() and MODE_NOW['mode'] in ('cool', 'heat'):      # owner 21 Dec 6:15 pm, priority: one room far behind, the rest nearly there -> the rest give it their air
        worst = max(rooms, key=lambda r: rooms[r]['over'])
        if rooms[worst]['over'] >= PRIORITY_OVER:
            h = [p for p in HIST.get(worst, []) if time.time() - p[0] <= 600]
            falling = len(h) > 1 and h[-1][0] - h[0][0] >= 300 and (h[0][1] - h[-1][1]) * (-1 if MODE_NOW['mode'] == 'heat' else 1) >= PRIORITY_FALL     # the hot room is coming down: give some back
            for r in out:      # owner 21 Dec 6:55 pm: the cap rises with the room's own warmth, so no room drifts far past half a degree over
                if r != worst and rooms[r]['over'] < PRIORITY_NEAR and not rooms[r].get('blast'):
                    cap = PRIORITY_CAP + (PRIORITY_BACK if falling else 0) + max(0, rooms[r]['over'] - BAND) * PRIORITY_PER
                    out[r] = min(out[r], int(round(cap / 5) * 5))
    for r, extra in DUCT.items():             # duct distance: same curve, offset per room (Bedroom 2 ran 0.2-0.3 warmer than the rest at the same opening, 21 Dec)
        if out.get(r) and not rooms[r]['cold'] and not rooms[r].get('blast'): out[r] = min(TOP, out[r] + extra, max(rooms[r]['cur'] - FALL_STEP, MIN_OPEN + extra) if rooms[r].get('falling') else TOP)
    if spill and MODE_NOW['mode'] in ('heat', 'cool') and rooms['shared_rooms']['over'] <= -HEAT_PAST:      # Shared is warm enough: spare air to the bedrooms that are not
        short = [r for r in out if not rooms[r]['cold']]; spare = spill_total() - fixed - rooms['shared_rooms']['aim'] - sum(out.values())
        for r in short: out[r] = max(out[r], min(normal_top(), out[r] + max(0, spare) // len(short) // 5 * 5))
    if spill: out['shared_rooms'] = min(rooms['shared_rooms'].get('boost') or max(rooms['shared_rooms']['aim'], (spill_total() if rooms['shared_rooms']['over'] > (BAND if rooms['shared_rooms']['cur'] > MAX_OPEN else WELL) else MAX_OPEN) if MODE_NOW['mode'] == 'heat' else MAX_OPEN if night() else COOL_DAY_MAX), max(rooms['shared_rooms']['aim'], spill_total() - fixed - sum(out.values())))      # owner 23 Dec 11:10 pm: heating, Shared Rooms opens past 50 only while well short; low and slow once close
    pf = person_fan()      # owner 21 Dec 9:40 pm: a person turned the fan down -> vents line up with it (total no more than that fan carries)
    if pf:
        cap = max(dict(FAN_CAN).get(pf, 79) + 9 - fixed, MIN_OPEN * len(out))
        while sum(out.values()) > cap: r = max(out, key=out.get); out[r] -= 5   # ponytail: trim the widest vent first; fine for 4 rooms
    return out

FRESH = set()         # rooms seen off: once back on, the vent goes straight to its proper level instead of easing down from where it was left (Bedroom 3's was at 100, 22 Dec)
SEENON = {}           # room -> [on, since, changed]: on/off as last seen while the unit ran (owner 21 Dec: presses on the AirTouch tablet)
TABLET_SETTLE = 20    # seconds a room must stay as it is before a change made at the AirTouch counts as a press (off-on-off = off)

ODD = set()           # rooms that were on with an "off" noted at the last look

def note_press(r, want, tok, why):
    req('/api/services/input_select/select_option', {'entity_id': PRESS + r, 'option': want}, tok)
    log(r, why); RECENT.append(f"{time.strftime('%H:%M')} {r} {why}")

def wall_switches(tok, unit):
    """owner 24 Dec: the panel and the room switches must agree. A room we closed already reads off at its switch, so a person who wants it off
    presses on, then off, within a second or two: too quick for a look once a minute, so read what happened from Home Assistant's history.
    A room switched off while the unit sleeps counts too, and a room that is on never keeps an old "off" note."""
    if not LIVE: return
    mine = closed() if CLOSE_COLD else set(); resting = unit == 'off' and bool(note().get('mode'))
    start = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 150))
    hist = req(f'/api/history/period/{start}?filter_entity_id=' + ','.join(f'climate.{r}' for r in ALL), None, tok)
    for l in hist if isinstance(hist, list) else []:
        if not l: continue
        r = l[0]['entity_id'].split('.')[1]; went = [(b['state'], datetime.datetime.fromisoformat(b['last_changed'].replace('Z', '+00:00')).timestamp()) for a, b in zip(l, l[1:]) if a['state'] != b['state'] and 'un' not in (a['state'][:2], b['state'][:2])]
        if not went or went[-1][0] != 'off' or get(f'/api/states/{PRESS}{r}', tok)['state'] == 'off': continue
        flick = len(went) > 1 and went[-2][0] in ON_MODES and went[-1][1] - went[-2][1] <= 30 and went[-2][1] > REASSERT.get(r, 0) + 5      # on then off, and not our vent moving
        if flick or resting and r not in mine: note_press(r, 'off', tok, 'turned off at its switch, so it stays off')
    odd = {r for r in ALL if get(f'/api/states/climate.{r}', tok)['state'] in ON_MODES and get(f'/api/states/{PRESS}{r}', tok)['state'] == 'off'}
    for r in odd & ODD: note_press(r, 'fan_only', tok, 'is on at its switch, noted')      # seen twice, a minute apart: not a panel press still on its way
    ODD.clear(); ODD.update(odd)

def tablet_press(r, on, mine, tok):
    """A room switched on or off at the AirTouch tablet (not our panel, not by us) is a person's press: note it like a panel press."""
    s = SEENON.get(r)
    if s is None: SEENON[r] = [on, time.time(), False]; return
    if on != s[0]: SEENON[r] = [on, time.time(), True]; return
    if not s[2] or time.time() - s[1] < TABLET_SETTLE: return
    s[2] = False
    if not LIVE: return
    want = 'off' if not on else 'fan_only'
    if not on and r in mine: return                                   # our own close to 0 %: not a person
    cur = get(f'/api/states/{PRESS}{r}', tok)['state']
    if (cur == 'off') == (not on): return                             # already noted that way
    req('/api/services/input_select/select_option', {'entity_id': PRESS + r, 'option': want}, tok)
    log(r, f"turned {'on' if on else 'off'} at the AirTouch - noted as the person's choice"); RECENT.append(f"{time.strftime('%H:%M')} {r} turned {'on' if on else 'off'} at the AirTouch")

ASKED = {}      # the rooms' set points when we last matched the unit to them
UNIT_FILE = '/var/lib/windpush/unit_at.json'      # kept on disk so the panel shows the asked-for number after a restart too
try: UNIT_AT = json.load(open(UNIT_FILE))
except Exception: UNIT_AT = {}
# UNIT_AT: {'set': what we last gave the unit, 'for': the room set point it stands for}, for the panel
HEAT_MAX = 27               # the most this Daikin takes on heat (the AirTouch says so, 24 Dec; Home Assistant wrongly offers 32)
LEAD_FAR, LEAD_NEAR = 2, 1      # heating: the unit's own sensor reads ~2.5 warmer than the rooms and it cuts out 2 past its set point (measured 23 Dec: off at 25, room 22.4 of 23)
def unit_follows(tok, unit, rooms):
    """owner 23 Dec: a room set past the unit's own temperature takes the unit with it, or the unit stops early. Heating, the unit aims LEAD_FAR over the
    rooms while one is well short, LEAD_NEAR once close and level with them once there, so it slows down instead of cutting out and blowing cool. A unit temperature a person
    picks is left alone until a room is changed."""
    if unit not in ('cool', 'heat') or not LIVE or not rooms: return
    wants = {r: x['want'] for r, x in rooms.items()}; new = wants != ASKED
    own = get(f'/api/states/{UNIT}', tok)['attributes'].get('temperature')
    if own is None or not new and own != UNIT_AT.get('set'): return
    ASKED.clear(); ASKED.update(wants)
    if unit == 'heat':
        top, worst = math.ceil(max(wants.values())), max(x['over'] for x in rooms.values())
        was = UNIT_AT.get('lead', LEAD_NEAR)
        lead = LEAD_FAR if worst > (BAND if was == LEAD_FAR else WELL) else LEAD_NEAR if worst >= HOLD or was and worst > -HEAT_PAST else 0; need = top + lead
        t = get(f'/api/states/{UNIT}', tok)['attributes'].get('current_temperature')
        if COMP['idle'] and worst > HEAT_NAP and t is not None: need = min(top + 4, max(need, int(t) + 1))      # cut out with a room still short: start it again
        need = min(need, HEAT_MAX)
        # aims      # 2 over, 1 once close, level once there: hover, don't overshoot
    else: top = need = min(own, math.floor(min(wants.values()))); lead = 0
    if own != need:
        service('climate/set_temperature', {'entity_id': UNIT, 'temperature': need}, tok); log('unit set to', need, 'for rooms at', f'{top} (was {own})')
    now = {'set': need, 'lead': lead, 'for': top}
    if now != UNIT_AT:
        UNIT_AT.update(now)
        with open(UNIT_FILE, 'w') as f: json.dump(now, f)

def dampers(tok, unit):
    mine, kept = (closed(), held()) if CLOSE_COLD else (set(), set())
    rooms, fixed = {}, 0
    out = outside(tok); MODE_NOW['mode'] = unit
    for r in ROOMS:          # DUCT is taken off a held opening, because plan() adds it again (it used to ratchet up 15 % at a time)
        st = get(f'/api/states/climate.{r}', tok); on = st['state'] in ON_MODES
        tablet_press(r, on, mine, tok)
        if r in mine and get(f'/api/states/{PRESS}{r}', tok)['state'] == 'off':      # a person pressed off: theirs now, and it stays off
            mine = closed(mine - {r}); on = False; log(r, 'turned off by a person')
        if not on and r not in mine:
            SENT.pop(r, None); FRESH.add(r); log(r, 'is off - left alone'); continue                                  # moving its damper could turn it on
        temp, want = st['attributes'].get('current_temperature'), wanted(r, tok)
        cur = get(f'/api/states/cover.{r}_damper', tok)['attributes'].get('current_position')
        if temp is None or cur is None:
            fixed += int(cur or 0); log(r, 'no reading - left alone'); continue
        temp, cur = float(temp), int(cur)
        stuck = r in mine and cur > 0 and not on                     # the vent moved but the AirTouch still has the room off
        if r in mine and cur > 0 and on:                             # opened, and not by us
            if time.time() - note().get('since', 0) > 150: kept = kept | {r}; log(r, 'opened by a person - keeps some air')     # otherwise it only came back on with the unit
            mine = closed(mine - {r}, kept)
        rooms[r] = {'temp': temp, 'want': want, 'cur': cur, 'stuck': stuck, 'over': beyond(temp, want, unit),
                    'aim': aim(temp, want, unit == 'heat')}
        if rooms[r]['aim'] < cur and rooms[r]['over'] > (HEAT_CLEAR if unit == 'heat' else HOLD_TO): rooms[r]['aim'] = max(rooms[r]['aim'], min(0 if r in FRESH else cur - DUCT.get(r, 0), normal_top(unit == 'heat')))   # a hold never lowers an aim (it knocked Shared 90 -> 75, 21 Dec 6:32 pm)      # owner 21 Dec 6:10 pm: keep the opening until the room is within 0.1 of its set point
        elif rooms[r]['aim'] < cur: rooms[r]['aim'] = max(rooms[r]['aim'], min(0 if r in FRESH else cur - DUCT.get(r, 0), aim(rooms[r]['over'] + HOLD, 0)))     # close only once clearly past the step
        h = HIST.get(r, [])
        near = [p[1] for p in h if h[-1][0] - p[0] <= 900 and p[0] >= note().get('since', 0)]; rise = round(near[-1] - min(near), 2) if near else 0      # since the unit went to this mode, so a rest's warming doesn't count
        rooms[r]['blast'] = BOOST['on'] and unit in ('cool', 'heat', 'fan_only') and (r == 'shared_rooms' or rooms[r]['over'] > GIVE_AT) or unit == 'heat' and rooms[r]['over'] >= BLAST_OVER or unit == 'cool' and (rooms[r]['over'] >= BLAST_OVER or rooms[r]['over'] > BAND and rise >= BLAST_RISE)
        if rooms[r]['blast']: BLAST.add(r)
        else: BLAST.discard(r)
        rooms[r]['falling'] = not rooms[r]['blast'] and unit == 'cool' and cur > MIN_OPEN and len(h) > 1 and h[-1][0] - h[0][0] >= 300 and h[0][1] - h[-1][1] >= 0.1
        if rooms[r]['falling']: rooms[r]['aim'] = min(rooms[r]['aim'], max(cur - FALL_STEP, MIN_OPEN))   # owner 21 Dec midnight: cooling now -> come down 5 every 5 min, stop when it stops cooling
        rooms[r]['boost'] = TOP if rooms[r]['blast'] else unrestricted(r, rooms[r]['over'], cur, unit, out) if not rooms[r]['falling'] else None
        if rooms[r]['blast']: rooms[r]['aim'] = TOP
        if rooms[r]['boost']:
            # heating: the ladder's own small step (30, 40, 60), not the night top of 50, so it can't overshoot
            lim = min(TOP, max(rooms[r]['aim'] if unit == 'heat' else normal_top(), rooms[r]['boost']))
            rooms[r]['boost'] = rooms[r]['aim'] = min(TOP, lim + (hover(r, rooms[r], lim, unit) if unit != 'heat' else 0))
        elif unit == 'cool' and rooms[r]['over'] > HOLD_TO:    # owner 21 Dec 6 pm: any room, by day, not cooling: 5 % more every 5 min, to 90 (100 in extreme heat)
            base = rooms[r]['aim']; rooms[r]['aim'] = min(TOP, base + hover(r, rooms[r], base, unit))
            if rooms[r]['aim'] > base: rooms[r]['boost'] = rooms[r]['aim']
        else: HOVER.pop(r, None)
    if not rooms: return      # every room is off with the unit on: nothing to move (this used to error)
    unit_follows(tok, unit, rooms)
    easy = unit in ('cool', 'heat') and settled([x['over'] for x in rooms.values()])
    for r, x in rooms.items():
        if r in kept and not cold(x['temp'], x['want'], unit, True, easy): kept = kept - {r}; closed(held=kept)     # warm again: back to normal
        x['cold'] = r not in kept and cold(x['temp'], x['want'], unit, r in mine or x['cur'] == REST_OPEN, easy)
    aims = plan(rooms, fixed); PLAN.clear(); PLAN.update(aims)
    remember(rooms); save_level()
    try: json.dump(HOVER, open(HOVER_FILE, 'w'))
    except Exception: pass
    now = time.time()
    for r, x in rooms.items():                                       # stall alarm: over its set point and still warming
        s = STALL.get(r)
        better = s is not None and (x['temp'] > s[1] if unit == 'heat' else x['temp'] < s[1])   # moving the right way: start the clock again
        if s is None or x['over'] <= BAND or better:
            STALL[r] = [now, x['temp']]; continue
        if now - s[0] >= STALL_TIME:
            if abs(x['temp'] - s[1]) >= STALL_RISE:
                log(r, f"STALLED: {s[1]:.1f} to {x['temp']:.1f} in {int((now - s[0]) / 60)} min with the vent at {x['cur']}% - vent sent again")
                RECENT.append(f"{time.strftime('%H:%M')} {r} not getting air: {s[1]:.1f}° to {x['temp']:.1f}°, vent sent again")
                REASSERT.pop(r, None)
            STALL[r] = [now, x['temp']]
    total = fixed + sum(x['cur'] for x in rooms.values()); least = min(spill_total(), fixed + sum(aims.values()))
    for r, x in rooms.items(): OVER[r] = x['over']
    est = total - sum(min(close_step(r) or FALL_STEP, x['cur'] - aims[r]) for r, x in rooms.items() if aims[r] < x['cur'])
    hold_close = fan_down_first(tok, unit, est)               # owner 21 Dec: drop the fan before closing vents, never more fan than the vents take
    for r in sorted(rooms, key=lambda r: aims[r] <= rooms[r]['cur']):                # vents that open go first
        x, cur = rooms[r], rooms[r]['cur']; OVER[r] = x['over']; new = MIN_OPEN if r in mine and aims[r] else aims[r] if r in FRESH and aims[r] < cur else move(cur, aims[r], r)
        if not x['stuck'] and new < cur and total + new - cur < least: new = cur                         # wait: the others have not opened far enough yet
        if hold_close and new < cur and not x['stuck']: new = cur; log(r, 'waits for the fan to come down before closing')
        total += new - cur
        if new <= aims[r]: FRESH.discard(r)
        if new == cur and not x['stuck']:
            log(r, f"{x['temp']:.1f}/{x['want']:.1f}", 'damper', cur, 'holds'); SENT[r] = cur
            if LIVE and cur > 0 and time.time() - REASSERT.get(r, 0) > REASSERT_EVERY:
                if get(f'/api/states/{UNIT}', tok)['state'] not in ON_MODES: log('unit went off before sending - stopped'); return
                service('cover/set_cover_position', {'entity_id': f'cover.{r}_damper', 'position': cur}, tok)
                REASSERT[r] = time.time(); log(r, 'vent', cur, 'sent again, so the AirTouch keeps it there')
            continue
        log(r, f"{x['temp']:.1f}/{x['want']:.1f}", 'damper', cur, '->', new, f'(aim {aims[r]})', '' if LIVE else '[dry run]')
        if not LIVE: continue
        if get(f'/api/states/{UNIT}', tok)['state'] not in ON_MODES:      # still on at the moment of sending?
            log('unit went off before sending - stopped'); return
        if new == 0 and r not in mine:                                # the room is on right now, so the button must say on before we close it
            req('/api/services/input_select/select_option', {'entity_id': PRESS + r, 'option': 'fan_only'}, tok)
        if new == 0: mine = closed(mine | {r})                        # noted before sending, taken back if the command fails
        try: service('cover/set_cover_position', {'entity_id': f'cover.{r}_damper', 'position': new}, tok)
        except Exception:
            if new == 0: closed(mine - {r})
            raise
        SENT[r] = new; REASSERT[r] = time.time()
        if new > 0 and r in mine: mine = closed(mine - {r})
        RECENT.append(f"{time.strftime('%H:%M')} {r} vent {cur}% to {new}%")
    trend = lambda r: (lambda h: h[-1][1] - h[0][1] if h else 0)([p for p in HIST.get(r, []) if now - p[0] <= WARM_LOOK]) * (-1 if unit == 'heat' else 1)
    act = [r for r, x in rooms.items() if unit != 'heat' or x['over'] > -HEAT_PAST] or list(rooms)      # heating: only rooms still short count, or two warm bedrooms hide a cold one
    n = max(len(act), 1); fan_rule(tok, unit, total, sum(rooms[r]['over'] for r in act) / n, sum(map(trend, act)) / n)

FANS = ['diffuse', 'low', 'medium', 'high']      # diffuse = Quiet on the panel
FAN_FILE = '/var/lib/windpush/fan.json'      # {'last': the fan as we know it, 'at': when it last changed, 'sent': when we last sent one, 'person_until': a person's pick is kept until}
FAN_CAN = (('high', 160), ('medium', 110), ('low', 80))   # four vents ADDED UP: the most fan we ever run for this much open (no pressure blowback); below 80 only Quiet
FAN_GAP = 300       # at least this long between our fan changes, and twice this to climb when rooms are level rather than rising
FAN_LAG = 90        # seconds Home Assistant may take to report our own fan change
FAN_PERSON = 300    # a fan a person picks is kept this long, then moves one step at a time
FAN_BEHIND = 0.3    # rooms this far over on average and not coming down: the fan may climb

def fan_state():
    try: return json.load(open(FAN_FILE))
    except Exception: return {}

def fan_mark(mode, **more):
    """The fan as we just set it, so it isn't taken for a person's."""
    json.dump({'last': mode, 'at': time.time(), 'sent': time.time(), **more}, open(FAN_FILE, 'w'))

def fan_cap(total):
    for lvl, line in FAN_CAN:
        if total >= line: return lvl
    return 'diffuse'

def fan_set(tok, cur, want, why):
    if get(f'/api/states/{UNIT}', tok)['state'] not in ON_MODES: return
    service('climate/set_fan_mode', {'entity_id': UNIT, 'fan_mode': want}, tok); fan_mark(want)
    log('fan', cur, '->', want, f'({why})'); RECENT.append(f"{time.strftime('%H:%M')} fan {cur} to {want}, {why}")

def fan_down_first(tok, unit, after):
    """If the vents are about to close below what the fan needs, bring it down now (no waiting) and hold the closing one tick."""
    f = fan_state(); cur = f.get('last')
    if cur not in FANS or not LIVE or unit not in ('cool', 'heat', 'fan_only') or note().get('resting') or time.time() < f.get('person_until', 0): return False      # a person's pick: the vents line up with it instead
    if get(f'/api/states/{UNIT}', tok)['attributes'].get('fan_mode') != cur or FANS.index(fan_cap(after)) >= FANS.index(cur): return False
    fan_set(tok, cur, fan_cap(after), f'before vents close to about {after}% added up'); return True

def fan_rule(tok, unit, total, behind, trend):
    """owner 22 Dec: "the aim is always to have it as close to set temp at lowest possible fan". So it climbs one level only when the rooms are
    over and the fan we have isn't bringing them down, and steps down as soon as they are close or coming down nicely.
    behind = how far over the rooms are on average; trend = their average change over WARM_LOOK (minus = getting there).
    High is for a blast, or for rooms still rising on Medium. Never more fan than the open vents take."""
    if unit not in ('cool', 'heat', 'fan_only') or note().get('resting'): return   # resting stays on Quiet
    f, now = fan_state(), time.time(); cur = get(f'/api/states/{UNIT}', tok)['attributes'].get('fan_mode')
    if cur not in FANS: return
    if cur != f.get('last', cur):
        if now - f.get('sent', 0) < FAN_LAG: return                          # our own change, not reported back yet
        f = {'last': cur, 'at': now, 'person_until': now + FAN_PERSON}; log('fan set to', cur, 'by a person - kept 5 min, then one step at a time')
    f.setdefault('last', cur); f.setdefault('at', now); json.dump(f, open(FAN_FILE, 'w'))
    if now < f.get('person_until', 0) or not LIVE: return
    i, cap, age = FANS.index(cur), FANS.index(fan_cap(total)), now - f['at'] + 5
    if BLAST:                                                                # far over, outpacing us, or Boost: straight to High as the vents allow
        if min(3, cap) > i: fan_set(tok, cur, FANS[min(3, cap)], 'a room is far over or Boost is on')
        return
    if age < FAN_GAP: return
    if i > cap: fan_set(tok, cur, FANS[i - 1], f'vents add up to only {total}%'); return
    if unit == 'fan_only': return                                            # nothing to chase: stays as picked
    rising, falling = trend >= 0.02, trend <= -0.02                          # one room of four moving 0.1
    if i and not (rising and behind > 0) and (behind <= FAN_BEHIND or falling and behind <= BAND or BOOST.get('ease')): fan_set(tok, cur, FANS[i - 1], 'rooms are close, so quieter')
    elif behind > FAN_BEHIND and not falling and i < min(FANS.index(fan_cap(total - STEP)), 3 if rising else 2) and (rising or age >= 2 * FAN_GAP): fan_set(tok, cur, FANS[i + 1], 'rooms are over and not coming down')

def watch(tok):
    """Between ticks: put back any vent that jumped without us."""
    if not LIVE or get(f'/api/states/{SMART}', tok)['state'] != 'on': return
    if START and auto_rule(tok, get(f'/api/states/{UNIT}', tok)['state']): return      # Context auto pressed: starts within 10 seconds
    if START: side(tok, get(f'/api/states/{UNIT}', tok)['state'])          # within 10 seconds, so it can't undo a temperature set just after
    for r in list(SENT):
        cur = get(f'/api/states/cover.{r}_damper', tok)['attributes'].get('current_position')
        if cur is None or not SENT[r] or abs(int(cur) - SENT[r]) <= STEP: continue
        if get(f'/api/states/climate.{r}', tok)['state'] not in ON_MODES: continue                  # off: never touched
        COUNTERED[r] = [t for t in COUNTERED.get(r, []) if time.time() - t < 600]
        if len(COUNTERED[r]) >= 3: continue
        if get(f'/api/states/{UNIT}', tok)['state'] not in ON_MODES: return
        COUNTERED[r].append(time.time())
        service('cover/set_cover_position', {'entity_id': f'cover.{r}_damper', 'position': SENT[r]}, tok)
        log(r, 'jumped to', cur, 'without us - put back to', SENT[r], '(3 times in 10 minutes: easing it back from now on)' if len(COUNTERED[r]) == 3 else '')
        RECENT.append(f"{time.strftime('%H:%M')} {r} vent jumped to {cur}%, put back to {SENT[r]}%")

def main():
    once = '--once' in sys.argv
    log('start', 'LIVE' if LIVE else 'dry run')
    tok, born = None, 0.0
    while True:
        # Home Assistant logins last 30 minutes: log in again well before that, and straight away after any failed tick.
        for attempt in (1, 2):
            try:
                if tok is None or time.monotonic() - born > TOKEN_LIFE:
                    tok, born = admin(), time.monotonic()
                tick(tok)
                break
            except Exception as e:
                log('error', f'(try {attempt})', type(e).__name__, str(e)[:200])
                tok = None
        if once: return
        end = time.monotonic() + TICK
        while time.monotonic() + WATCH < end:
            time.sleep(WATCH)
            try:
                if tok: watch(tok)
            except Exception as e: log('error', '(watch)', type(e).__name__, str(e)[:200]); break      # the next tick logs in again if needed
        time.sleep(max(0, end - time.monotonic()))

if __name__ == '__main__':
    main()
