"""Offline rules check for controller in a small pretend house (nothing real is read or sent): python3 test_controller.py"""
import controller as c, datetime, json, os, random, tempfile
import time as real
T = tempfile.mkdtemp()
for k in [k for k in vars(c) if k.endswith('_FILE') or k == 'LAST_UNIT']: setattr(c, k, f'{T}/{k}.json')      # never the live controller's own notes
c.LIVE = c.CLOSE_COLD = c.SLEEP = True; c.START = False; c.LOG = '/dev/null'; LOGS = []; c.log = lambda *a: LOGS.append(' '.join(map(str, a)))
c.RECENT = type('L', (list,), {})(); BOOSTER = 'input_boolean.aircon_boost'; NIGHT = [False]; c.night = lambda: NIGHT[0]; UP = [1e6]; c.uptime = lambda: UP[0]

class House:
    def __init__(h, temp=24.0, unit='cool', fan='low'):
        h.t = dict.fromkeys(c.ALL, temp); h.on = dict.fromkeys(c.ALL, True); h.v = dict(shared_rooms=50, main_bedroom=10, bedroom_2=20, bedroom_3=10)
        h.unit, h.fan, h.smart, h.grid = unit, fan, 'on', True; h.flags = {c.ASLEEP: 'off', BOOSTER: 'off', c.AUTO: 'off'}; h.press = dict.fromkeys(c.ALL, 'fan_only')
        h.want = dict.fromkeys(c.ALL, '24.0'); h.at = dict.fromkeys(c.ALL, 24.0); h.clock = 1e9; h.sent = []; h.lag = None; h.own = 24; h.sens = None; h.hist = {}
    def req(h, path, data=None, tok=None, **k):
        e = path.split('/')[-1]
        if 'services' in path:
            h.sent.append((e, *data.values())); i = data.get('entity_id', '')
            if e == 'select_option': h.press[i.replace(c.PRESS, '')] = data['option']
            elif e == 'set_hvac_mode' and i == c.UNIT: h.unit = data['hvac_mode']
            elif e == 'set_hvac_mode': assert h.unit in c.ON_MODES; h.on[i.split('.')[1]] = data['hvac_mode'] != 'off'
            elif e == 'set_fan_mode': assert h.unit in c.ON_MODES; h.fan = data['fan_mode']
            elif e == 'set_temperature': assert i == c.UNIT, 'a room temperature was sent to the AirTouch'; h.own = data['temperature']
            elif e == 'set_value': h.want[i.replace(c.TARGET, '')] = str(data['value'])
            elif 'input_boolean' in path: h.flags[i] = e[5:]
            elif 'cover/' in path:
                r = i[6:-7]; assert h.unit in c.ON_MODES, 'a vent was sent while the unit was off'; h.v[r] = data['position']; h.on[r] = data['position'] > 0
            return []
        if data is not None: return {}
        if 'history' in path: return [[{'entity_id': 'climate.' + r, 'state': s, 'last_changed': datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat()} for s, t in l] for r, l in h.hist.items()]
        if e == c.UNIT: return {'state': h.unit, 'attributes': {'fan_mode': h.lag or h.fan, 'temperature': h.own, 'current_temperature': h.sens}}
        if e == c.SMART: return {'state': h.smart}
        if e in h.flags: return {'state': h.flags[e]}
        if 'room_target' in e: return {'state': h.want[e.replace(c.TARGET, '')]}
        if 'room_intent' in e: return {'state': h.press[e.replace(c.PRESS, '')]}
        if 'forecast' in e: return {'state': 'x', 'attributes': {'temperature': 20}}
        if 'solar' in e: return {'state': 'x', 'attributes': {'grid_on': h.grid}}
        r = e.split('.')[1].replace('_damper', '')
        return {'state': 'fan_only' if h.on[r] else 'off', 'attributes': {'current_temperature': h.t[r], 'temperature': h.at[r], 'current_position': h.v[r]}}
    def run(h, mins, drift=None):
        h.sent = []; c.req = h.req
        for _ in range(mins):
            h.clock += 60; c.time = type('T', (), {**vars(real), 'time': staticmethod(lambda: h.clock), 'sleep': staticmethod(lambda s: None)})
            for r, d in (drift or {}).items(): h.t[r] = round(h.t[r] + d, 3)
            c.tick('t')
        return [x[2] for x in h.sent if x[:2] == ('set_hvac_mode', c.UNIT)]

def house(**k):
    for f in os.listdir(T): os.replace(f'{T}/{f}', f'{T}/old')
    for d in (c.LAST, c.SENT, c.COUNTERED, c.HIST, c.FELL, c.ROSE, c.OVER, c.HOVER, c.LEVEL, c.STALL, c.REASSERT, c.SEENON, c.BLAST, c.BOOST, c.FRESH, c.DONE, c.ASKED, c.UNIT_AT, c.ODD): d.clear()
    c.COMP['idle'] = False
    c.BOOST['on'] = False; c.WAS_SMART['on'] = None; UP[0] = 1e6; NIGHT[0] = False; LOGS.clear(); return House(**k)
every = lambda x: dict.fromkeys(c.ALL, x)

# OFF: nothing is sent while the unit is off or unknown, or Smart control is off
for k in ('off', 'unavailable', 'auto'): h = house(unit=k, temp=30); h.run(30); assert h.sent == [], (k, h.sent)
h = house(temp=30); h.smart = 'off'; h.run(30); assert h.sent == []

# POWER: on before the cut and off after it -> back on, once. Off before stays off. No contact yet: decided later.
def cut(before, after='off', gap=600, first=None):
    h = house(temp=25, unit=before); h.run(3); h.clock += gap; UP[0] = 60
    if first: h.unit = first; assert h.run(2) == []
    h.unit = after; got = h.run(1); return h, got
for m in ('cool', 'heat', 'fan_only'): assert cut(m)[1] == [m], m
h, got = cut('cool'); h.unit = 'off'; UP[0] = 200; assert h.run(20) == []                                     # Off pressed after the power came back: stays off
assert cut('off')[1] == [] and cut('cool', 'fan_only')[1] == [] and cut('cool', gap=86400)[1] == []
assert cut('cool', first='unavailable')[1] == ['cool']
h = house(unit='cool'); h.run(3); h.unit = 'off'; h.run(1); h.clock += 600; UP[0] = 60; assert h.run(5) == []     # turned off by a person, then the cut
h = house(unit='cool'); h.run(3); h.unit = 'off'; assert h.run(60) == []                                      # no power cut at all: Off is Off

# BOOST: all to 100 % and High; bedrooms at their set point ease off; no rest while it is on; off after 15 min held, not when flapping
h = house(temp=26); h.flags[BOOSTER] = 'on'; h.run(12); assert set(h.v.values()) == {100} and h.fan == 'high', (h.v, h.fan)
json.dump({'shared_rooms': -15}, open(T + '/trim.json', 'w')); h.run(3); assert h.v['shared_rooms'] == 100
h.t['main_bedroom'] = 24.0; h.run(20); assert h.v['main_bedroom'] < 100 and h.v['shared_rooms'] == 100
h = house(temp=23.8); h.flags[BOOSTER] = 'on'; assert h.run(60) == [] and h.flags[BOOSTER] == 'on'             # all just under: the old code rested here
for i in range(60): h.t['shared_rooms'] = 23.5 if i % 10 else 23.6; h.run(1)
assert h.flags[BOOSTER] == 'on'
h.t['shared_rooms'] = 23.6; h.run(1); h.t['shared_rooms'] = 23.5; h.run(14); assert h.flags[BOOSTER] == 'on'; h.run(3); assert h.flags[BOOSTER] == 'off'
# Boost pressed off: down 5 % every 2 min
h = house(temp=24.3); h.flags[BOOSTER] = 'on'; h.run(10); h.flags[BOOSTER] = 'off'; was = h.v['shared_rooms']; h.run(11); assert was == 100 and 70 <= h.v['shared_rooms'] <= 75, h.v
# Boost pressed while resting: straight back to cool
h = house(temp=23.8); assert h.run(20) == ['fan_only']; h.flags[BOOSTER] = 'on'; assert h.run(2) == ['cool']

# REST: Quiet fan; back to cool past the set point; off once all are 0.4 under for 10 min; the same on any set point
for sp in (21.0, 24.0):
    h = house(temp=sp - .2); h.want = every(str(sp)); assert h.run(20) == ['fan_only'] and h.fan == 'diffuse' and h.run(60) == [], sp
    h.t = every(sp + .4); assert h.run(20) == [], sp                                # half a degree over in any room is the line (owner 24 Dec)
    h.t['main_bedroom'] = sp + .5; assert h.run(2) == ['cool'] and h.fan == 'diffuse', (sp, h.fan)
    h = house(temp=sp - .2); h.want = every(str(sp)); h.run(20); h.t['shared_rooms'] = sp + 1; assert h.run(12) == ['cool'], sp     # one room a degree over is enough
    h = house(temp=sp - .2); h.want = every(str(sp)); h.run(20); h.t = every(sp - .9); h.t['bedroom_2'] = sp - .3; assert h.run(60) == [], sp     # one room not under enough: keeps the fan
    h.t['bedroom_2'] = sp - .4; assert h.run(9) == [] and h.run(3) == ['off'] and h.run(60) == [], sp
    h.t['bedroom_2'] = sp - .1; assert h.run(30) == [], sp                                                      # not until a room is back at its set point
    h.t['bedroom_2'] = sp; assert h.run(2) == ['fan_only'] and h.run(60) == [], sp
h = house(temp=23.8); h.run(20); h.unit = 'off'; h.t = every(30); assert h.run(200) == []                      # Off pressed while resting: stays off
h = house(temp=23.8, unit='fan_only'); assert h.run(15) == ['off'] and h.flags[c.ASLEEP] == 'on'; h.grid = False; h.t['bedroom_3'] = 25; assert h.run(12) == ['fan_only']     # other modes sleep; a stale "power is out" can't block waking

h = house(temp=23.8); h.run(20)
for i in range(30): h.t = every(23.6 if i % 2 else 23.7); assert h.run(5) == []                                 # flapping round the line: never off
def asleep_(): h = house(temp=23.8); h.run(20); h.t = every(23.5); assert h.run(15) == ['off']; return h
h = asleep_(); h.flags[c.ASLEEP] = 'off'; h.t = every(26); assert h.run(200) == []                              # Off pressed while it had turned itself off: stays off
h = asleep_(); h.run(5); h.unit = 'fan_only'; assert h.run(120) == [] and h.flags[c.ASLEEP] == 'off'            # a person turns the fan back on: not turned off again
h = asleep_(); h.t = every(24.6); assert h.run(30) == ['fan_only', 'cool']                                      # warms up: fan, then cool

# a person's Fan stays Fan, however warm or cold (owner 24 Dec: only Context auto changes mode); Fan pressed while resting on fan is theirs too
c.START = True; json.dump({'cool': True, 'heat': True}, open(c.START_FILE, 'w'))
for t in (17, 24.6, 28): h = house(temp=24.2, unit='fan_only'); h.run(12); h.t = every(t); assert not {'cool', 'heat', 'dry'} & set(h.run(200)), t
c.START = False
h = house(temp=23.8); h.run(20); assert h.unit == 'fan_only'; h.flags[c.ASLEEP] = 'off'; h.run(3); h.t = every(25); assert h.run(100) == []
h = house(temp=23.8); h.run(20); h.t = every(24.6); h.run(12)
# then: close and creeping -> the fan climbs one level at a time, no blast; half a degree in 15 min -> 100 % and High
def back(drift, mins):
    h = house(temp=23.8); h.run(20); h.t = every(24.4); h.run(12); h.t = every(24.5); assert h.run(1) == ['cool']; seen = []
    for _ in range(mins): h.run(1, every(drift)); seen += [h.fan] if not seen or seen[-1] != h.fan else []
    return h, seen
h, seen = back(.008, 40); assert seen[0] == 'diffuse' and not c.BLAST and all(c.FANS.index(b) - c.FANS.index(a) <= 1 for a, b in zip(seen, seen[1:])) and len(seen) >= 2, (seen, h.v)
h, seen = back(.04, 22); assert set(h.v.values()) == {100} and h.fan == 'high', (seen, h.v)

# EASE and see-saw: comes down while cooling, holds while warming, does not open again on a wobble
h = house(temp=24.3); h.v = every(60); h.run(30, every(-.01)); assert h.v['main_bedroom'] < 60
v = h.v['main_bedroom']; c.FELL['main_bedroom'] = h.clock; h.t = every(24.4); c.HIST.clear(); h.run(10); assert h.v['main_bedroom'] <= v      # just came down, steady and close: stays
h.t['main_bedroom'] = 24.7; h.run(12); assert h.v['main_bedroom'] > v                                          # over the band: opens again
# at its set point a vent closes quickly; dropping fast, briskly; still over and drifting down, gently
def shut(t, d=0): h = house(temp=24.3); h.v = every(90); h.t['bedroom_2'] = t; h.run(4, {'bedroom_2': d}); return h.v['bedroom_2']
assert shut(23.6) <= 30 and shut(24.9, -.12) <= 80 and shut(24.3, -.01) >= 80, (shut(23.6), shut(24.9, -.12), shut(24.3, -.01))
# resting with every room under: nobody is held wide open, and there is still somewhere for the air to go
h = house(temp=23.6); h.v.update(shared_rooms=75, bedroom_2=90); assert h.run(20) == ['fan_only']; h.run(15); assert max(h.v.values()) <= 30 and sum(h.v.values()) >= 50, h.v
# Bedroom 2 is furthest down the duct: opens faster than Bedroom 3's and sits 15 % higher
h = house(temp=24.9); h.v.update(bedroom_2=10, bedroom_3=10); h.run(1); assert (h.v['bedroom_2'], h.v['bedroom_3']) == (25, 20), h.v
# BACK ON: a room left at 100 % while off drops straight into line when it is switched on
for t in (24.2, 24.7): h = house(temp=24.3); h.on['bedroom_3'] = False; h.v['bedroom_3'] = 100; h.t['bedroom_3'] = t; h.run(5); assert h.v['bedroom_3'] == 100; h.on['bedroom_3'] = True; h.run(3); assert h.v['bedroom_3'] <= 50, (t, h.v)
# BLAST: far over -> 100; and night does not stop it
for NIGHT_ in (False, True): h = house(temp=26); NIGHT[0] = NIGHT_; h.run(12); assert set(h.v.values()) == {100}
# HEAT (owner 24 Dec: no maximums): far short opens right up, day or night; close to the set point it is down to a gentle flow
for nt in (False, True):
    h = house(temp=22.4, unit='heat'); NIGHT[0] = nt; h.run(12); assert set(h.v.values()) == {100}, h.v
    h.t = every(23.6); h.run(40, every(.01)); assert max(h.v[r] for r in c.ALL if r != 'shared_rooms') <= 70 and h.fan == 'diffuse', (nt, h.v, h.fan)

# FAN: our own slow-to-report change is not a person; a person's pick holds 5 min, then never more fan than the vents carry
h = house(temp=26, fan='low'); h.run(1); h.lag = 'low'; h.run(1); h.lag = None; h.run(10); assert not any('by a person' in x for x in LOGS), LOGS
h = house(temp=24.0, fan='low'); h.run(3); h.fan = 'high'; h.run(4); assert h.fan == 'high'; h.run(14); assert h.fan in ('diffuse', 'low'), (h.fan, h.v)

# lowest fan that holds: open vents alone never raise it; rooms coming down keep it Quiet; level and over climbs to Medium at most; close steps it down
h = house(temp=25.2, fan='diffuse'); h.v = every(70); h.run(60, every(-.01)); assert h.fan == 'diffuse', (h.fan, h.v)
h = house(temp=24.8, fan='diffuse'); h.v = every(60); h.run(60); assert h.fan == 'medium', (h.fan, h.v)
h.t = every(24.1); h.run(25); assert h.fan == 'diffuse', (h.fan, h.v)

# SYNC: a temperature changed at the AirTouch reaches the panel, with the unit off too
for u in ('cool', 'off'): h = house(unit=u); h.run(2); h.at['bedroom_3'] = 22.0; h.run(1); assert float(h.want['bedroom_3']) == 22

# CONTEXT AUTO (owner 24 Dec): starts by the house, fan in the middle, cool as rooms creep up, heat at 18, cool at 27, back to fan once heat is not needed; never dry
c.START = True
def auto(temp, unit='off', **k): h = house(temp=temp, unit=unit, **k); h.run(2); h.flags[c.AUTO] = 'on'; h.run(1); return h
for t, m in ((17, 'heat'), (21, 'heat'), (21.1, 'fan_only'), (22.9, 'fan_only'), (23, 'cool'), (28, 'cool')): h = auto(t); assert h.unit == m, (t, h.unit)
h = auto(25, unit='heat'); assert h.unit == 'cool'
h = auto(22, unit='heat'); assert h.unit == 'fan_only' and set(h.want.values()) == {'24.0'}      # on heat's lower room settings, 22 would call for cooling
got = []
for t in (22, 23, 24, 24.6, 23.7, 22, 20, 19, 18.2): h.t = every(t); got += h.run(40)
assert got == ['off', 'fan_only', 'cool', 'fan_only', 'off'] and h.unit == 'off' and h.flags[c.AUTO] == 'on', got      # between 18 and the set point it rests, and never heats
h.t = every(18); assert h.run(5) == ['heat'] and h.want['bedroom_2'] == '19.0'; h.t = every(21.5); assert h.run(50) == ['off'] and h.run(70) == ['fan_only', 'off'], h.unit      # heat, asleep, an hour later fan
h.t = every(24.6); assert h.run(30)[-1] == 'cool' and h.flags[c.AUTO] == 'on'
# a mode a person picks, anywhere, ends it and stays; Off is off; heat rests in heat and wakes in heat
for m in ('off', 'heat', 'fan_only', 'dry'):
    h = auto(25); h.run(20); h.unit = m; h.run(1); assert h.flags[c.AUTO] == 'off', m
    for t in (17, 23, 26.4): h.t = every(t); assert not set(h.run(90)) - {'off', m}, (m, t, h.unit)
h = auto(25); h.run(5); h.flags[c.AUTO] = 'off'; h.unit = 'off'; h.flags[c.AUTO] = 'on'; h.run(1); assert h.flags[c.AUTO] == 'off'      # without a new press (its time stamp) that was an Off
# plain modes at the wrong extreme go off, once, and stay off; an ordinary house at 27 or 18 with the unit off is left alone
for m, a, t in (('heat', 25, 27), ('cool', 20, 18)): h = house(temp=a, unit=m); h.want = every('30.0' if m == 'heat' else '16.0'); h.run(3); h.t = every(t); assert h.run(5) == ['off'], m; assert h.run(200) == [], m
for t in (17, 28): h = house(temp=22, unit='off'); h.run(3); h.t = every(t); assert h.run(100) == [], t
h = auto(22); h.t = every(20); h.run(12); h.flags[BOOSTER] = 'on'; h.run(2); assert h.unit == 'heat'      # Boost in a cold house warms it
c.START = False

# random days with random presses: vents legal, nothing sent while off, an Off is only ever undone by the start rule
for seed in range(40):
    random.seed(seed); h = house(temp=random.uniform(18, 27), unit=random.choice(('off', 'cool', 'heat', 'fan_only', 'dry'))); d = 0; off = h.unit == 'off'
    for m in range(1440):
        NIGHT[0] = m < 540
        if random.random() < .004: d = random.uniform(-.02, .02)
        for r in h.t: h.t[r] = round(min(34, max(12, h.t[r] + d + random.uniform(-.06, .06))), 3)
        if random.random() < .005: h.flags[c.ASLEEP] = 'off'; h.unit = random.choice(('off', 'cool', 'heat', 'fan_only', 'dry')); off = h.unit == 'off'
        if random.random() < .003: h.flags[BOOSTER] = random.choice(('on', 'off'))
        if random.random() < .003: h.want[random.choice(c.ALL)] = str(random.choice((19.0, 21.0, 24.0, 25.5)))
        got = h.run(1); avg = sum(h.t.values()) / 4
        if off and got: assert avg >= 26.4 or avg <= 18.6, (seed, m, got, avg); off = False
        assert all(0 <= v <= 100 and v % 5 == 0 for v in h.v.values()), h.v
# HEAT (owner 24 Dec): asleep once every room is 0.3 over its set point, not while one is short; awake at 0.5 under; woken by a person it stays on until a room is short
h = house(temp=24.7, unit='off'); h.run(2); h.unit = 'heat'; assert h.run(12) == [] and h.run(8) == ['off'], (h.unit, LOGS[-3:])
h.t = every(23.6); assert h.run(30) == []; h.t['bedroom_3'] = 23.5; assert h.run(3) == ['heat'], (h.unit, LOGS[-3:])
h = house(temp=24.7, unit='off'); h.t['bedroom_3'] = 23.6; h.run(2); h.unit = 'heat'; assert h.run(90) == [], LOGS[-3:]      # one room short: stays on...
assert h.v['shared_rooms'] <= 15 and h.v['bedroom_3'] >= 60 and h.v['main_bedroom'] == h.v['bedroom_2'] == c.REST_OPEN, h.v      # ...and that room gets the air
h = house(temp=25, unit='off'); h.run(2); h.unit = 'heat'; h.run(20); assert h.unit == 'off'; h.unit = 'heat'; assert h.run(60) == [] and h.unit == 'heat', LOGS[-3:]
# a cold evening in an uneven house, 6 hours: every room gets there, none runs away, and the unit does not start and stop often
FANS_SEEN = []
def evening(nt, slow, out=10, start=None, want=None, mins=360):
    h = house(temp=21, unit='heat'); NIGHT[0] = nt; h.want = dict(shared_rooms='21.0', main_bedroom='20.0', bedroom_2='19.0', bedroom_3='21.0'); h.t = dict(shared_rooms=19.5, main_bedroom=18.5, bedroom_2=18.5, bedroom_3=19.0)
    gain = dict(shared_rooms=.0011, main_bedroom=.0013, bedroom_2=.0010, bedroom_3=.0013); gain[slow] *= .7; h.t.update(start or {}); h.want.update(want or {}); true = dict(h.t); FANS_SEEN.clear(); hi, lo, starts = every(-9), every(9), 0
    power = {'diffuse': 1, 'low': 1.3, 'medium': 1.6, 'high': 2}
    for m in range(360):
        for r in true:
            true[r] += (gain[r] * h.v[r] * power[h.fan] if h.unit == 'heat' else 0) - .0012 * (true[r] - out); h.t[r] = round(true[r], 1)
            if m > 150: g = true[r] - float(h.want[r]); hi[r], lo[r] = max(hi[r], g), min(lo[r], g)
        starts += h.run(1).count('heat'); FANS_SEEN.append((h.fan, round(true['shared_rooms'], 1), sum(h.v.values()), h.unit))
    return {r: (round(lo[r], 1), round(hi[r], 1)) for r in hi}, starts, h.fan
# 23 Dec 10:50 pm for real: Shared Rooms alone is short, everyone else warm. It gets the whole flow, gets there, and the fan ends on Quiet
got = evening(True, 'main_bedroom', 14, dict(shared_rooms=21.8, main_bedroom=21.1, bedroom_2=21.9, bedroom_3=22.0), dict(shared_rooms='23.0'), 360)
top = max(x[1] for x in FANS_SEEN); assert 23.2 <= top <= 23.7, (top, got); first = FANS_SEEN[:40]; assert all(x[2] >= 75 for x in first[4:] if x[1] < 22.3), first; assert all(x[2] <= 85 for x in first if 22.6 < x[1] and x[3] == 'heat'), first
near = [x[0] for x in FANS_SEEN if x[3] == 'heat' and 22.7 <= x[1]]; assert near and near.count('diffuse') >= .8 * len(near), near
for nt in (False, True):
    for slow in c.ALL:
        got = evening(nt, slow)
        assert all(lo >= -.7 and hi <= 1.0 for lo, hi in got[0].values()) and got[1] <= 8, (nt, slow, got)
# FOLLOW: heating, the unit aims 2 over the rooms while one is short and 1 once close; a unit temperature a person picks stays until a room changes; cooling goes down to the coolest room
h = house(temp=21, unit='heat'); h.own = 21; h.want = every('22.0'); h.run(3); assert h.own == 24, h.own; h.t = every(21.4); h.run(2); assert h.own == 24; h.t = every(21.5); h.run(2); assert h.own == 23, h.own
h.t = every(22.0); h.run(2); assert h.own == 23; h.t = every(22.3); h.run(2); assert h.own == 22; h.t = every(21.9); h.run(2); assert h.own == 22; h.t = every(21.8); h.run(2); assert h.own == 23, h.own
h.t = every(21.5); h.run(2); h.own = 20; h.run(10); assert h.own == 20; h.want['shared_rooms'] = '23.0'; h.run(2); assert h.own == 25, h.own
# compressor cut out (its sensor 2 over the unit's set point): a room nearly there -> asleep at once, on Quiet when it wakes; a room well short -> the aim goes up to start it again
h = house(temp=21.0, unit='heat', fan='low'); h.want = every('23.0'); h.run(6); h.t = every(22.8); h.run(2); h.sens = 26.0; assert h.run(2) == ['off'], LOGS[-4:]
h.sens = 18.0; h.fan = 'medium'; h.run(16); h.t['shared_rooms'] = 22.5; assert h.run(2) == ['heat'] and h.fan == 'diffuse'
h = house(temp=22.4, unit='heat'); h.want = every('23.0'); h.sens = 25.0; h.own = 23; h.run(1); assert h.own == 26, h.own
h = house(temp=22.0, unit='heat'); h.want = every('26.0'); h.run(3); assert h.own == 27, h.own      # never past what the unit takes
h = house(temp=25, unit='cool'); h.run(3); assert h.own == 24; h.want['main_bedroom'] = '22.0'; h.run(2); assert h.own == 22, h.own
# 24 Dec: the dip after a restart (0.5 to 0.8 short) is not 'well short': the vent stays at 50 and the unit 1 over; further than that it opens up
h = house(temp=22.5, unit='heat', fan='diffuse'); h.want = dict(shared_rooms='23.0', main_bedroom='20.0', bedroom_2='19.0', bedroom_3='21.0'); h.t.update(main_bedroom=21, bedroom_2=20.3, bedroom_3=21.7); h.v = dict(shared_rooms=50, main_bedroom=0, bedroom_2=0, bedroom_3=0); h.run(2)
h.t['shared_rooms'] = 22.2; h.run(8); assert h.v['shared_rooms'] == 50 and h.own == 24, (h.v, h.own)
h.t['shared_rooms'] = 22.0; h.run(8); assert h.v['shared_rooms'] == 80 and h.own == 25, (h.v, h.own)
# SWITCHES (owner 24 Dec): a room that is on never reads off because it is warm (or cool) enough: it rests at 5 %, in every mode. Turned on or up by a person, it stays on. Turned off, it stays off
for m, t in (('heat', 27.0), ('cool', 21.0), ('fan_only', 21.0), ('dry', 21.0)):
    h = house(temp=24.0, unit=m); h.t.update(bedroom_2=t, main_bedroom=t); h.t['shared_rooms'] = 22.8 if m == 'heat' else 25.2
    for i in range(40): h.run(1); assert all(h.on.values()) and min(h.v.values()) >= c.REST_OPEN and set(h.press.values()) == {'fan_only'}, (m, i, h.v, h.on)
    assert h.v['bedroom_2'] == c.REST_OPEN, (m, h.v)
h = house(temp=22.5, unit='heat'); h.want = every('23.0'); h.t['bedroom_2'] = 24.0; h.on['bedroom_2'] = False; h.press['bedroom_2'] = 'off'; h.run(5); assert not h.on['bedroom_2']
h.on['bedroom_2'] = True; h.press['bedroom_2'] = 'fan_only'; h.v['bedroom_2'] = 5; h.want['bedroom_2'] = '23.5'
for i in range(30): h.run(1); assert h.on['bedroom_2'] and h.press['bedroom_2'] == 'fan_only', (i, h.v)
h.on['bedroom_2'] = False; h.press['bedroom_2'] = 'off'; h.t['bedroom_2'] = 19.0; h.run(30); assert not h.on['bedroom_2']      # cold, and still off
# a room an older version had shut comes back by itself
h = house(temp=22.5, unit='heat'); h.want = every('23.0'); h.t['bedroom_2'] = 24.0; h.on['bedroom_2'] = False; h.v['bedroom_2'] = 0; c.closed({'bedroom_2'}); h.run(4); assert h.on['bedroom_2'] and h.v['bedroom_2'] == c.REST_OPEN, h.v
h = house(temp=24.7, unit='heat'); h.run(20); assert h.unit == 'off'; h.on['shared_rooms'] = False; h.hist = {'shared_rooms': [('fan_only', h.clock), ('off', h.clock + 9)]}; h.run(1); assert h.press['shared_rooms'] == 'off'
h = house(temp=22.0, unit='heat'); h.press['shared_rooms'] = 'off'; h.run(1); assert h.press['shared_rooms'] == 'off'; h.run(1); assert h.press['shared_rooms'] == 'fan_only'
print('ALL_RULES_PASS')
