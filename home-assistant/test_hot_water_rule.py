"""Every hot water choice, checked with Home Assistant's own template engine. Changes nothing. python3 test_hot_water_rule.py"""
import sys, json, urllib.request; import ha; import hot_water_rule as R
t = ha.admin(); ch = R.MAIN['actions'][2]['choose']
names = ['relink', 'turn on', 'end sun run', 'refused 70', 'target back to 60', 'end quick boost', 'boost again', 'boost done', 'quick boost', 'sun boost', 'ask for 70', 'kick at 70', 'kick boost', 'start normal']; bad = 0; assert len(names) == len(ch)
def ev(x):
    q = urllib.request.Request(ha.B + '/api/template', json.dumps({'template': x}).encode(), {'Authorization': 'Bearer ' + t, 'Content-Type': 'application/json'}); return urllib.request.urlopen(q).read().decode()
def go(label, want, **v):
    global bad; v = {'target': 60, 'keep': True, 'heating': False, 'quiet': 5, 'steady': 60, 'kicked': 120, 'mode_now': 'heat_pump', 'spare': -300, 'hot70': False, 'sun': False, 'quick': False, 'quick_for': 999, 'drop': 0, 'until': 52, 'low': 48, **v}; pre = ''.join('{%% set %s = %r %%}' % kv for kv in v.items())
    got = next((n for n, c in zip(names, ch) if ev(pre + c['conditions']).strip() == 'True'), 'nothing'); bad += got != want; print('ok ' if got == want else 'BAD', label, '->', got)
P = dict(mode_now='performance', heating=True)
go('59 at night', 'nothing', temp=59); go('57 at peak', 'nothing', temp=57); go('56 at peak', 'start normal', temp=56); go('59, some spare sun', 'start normal', temp=59, spare=1000); go('heating in normal at 52', 'nothing', temp=52, heating=True)
go('48', 'quick boost', temp=48); go('shower, 60 to 57', 'quick boost', temp=57, drop=3); go('shower while normal is heating', 'quick boost', temp=54, drop=3, heating=True, kicked=3); go('shower from 70, still 66', 'nothing', temp=66, drop=4)
go('quick boost, 45', 'nothing', temp=45, quick=True, quick_for=20, **P); go('quick boost, 5 min, 57', 'nothing', temp=57, quick=True, quick_for=5, **P); go('quick boost back to 52', 'end quick boost', temp=52, quick=True, quick_for=20, **P); go('quick boost never started', 'kick boost', temp=45, quick=True, mode_now='performance', kicked=25)
go('quick boost, command lost', 'boost again', temp=47, quick=True, quick_for=6); go('sun run, command lost', 'boost again', temp=59, spare=3000, sun=True); go('59, lots of sun', 'sun boost', temp=59, spare=3900); go('60, lots of sun, 70 not allowed', 'nothing', temp=60, spare=3900); go('60, lots of sun, 70 allowed', 'sun boost', temp=60, spare=3900, hot70=True); go('68, lots of sun, 70 allowed', 'nothing', temp=68, spare=3900, hot70=True)
S = dict(sun=True, hot70=True, target=70, **P); go('sun run at 65', 'nothing', temp=65, spare=1500, **S); go('sun run, 70 not set yet', 'ask for 70', temp=60, spare=3000, kicked=4, **{**S, 'target': 60}); go('70 refused for 15 min', 'refused 70', temp=60, spare=3000, kicked=16, **{**S, 'target': 60}); go('70 set, not heating', 'kick at 70', temp=62, spare=3000, **{**S, 'heating': False}); go('sun run, cloud', 'end sun run', temp=65, spare=-50, **S); go('sun run done', 'end sun run', temp=70, spare=1500, **S); go('70 switched off half way', 'end sun run', temp=65, spare=1500, **{**S, 'hot70': False}); go('plain sun run done', 'end sun run', temp=60, spare=1500, sun=True, **P); go('target stuck at 70', 'target back to 60', temp=63, target=70)
go('a person pressed Boost at 57, not started', 'kick boost', temp=57, mode_now='performance', steady=4); go('a person pressed Boost, heating, no sun', 'nothing', temp=57, **P); go('their Boost is done', 'boost done', temp=60, **P); go('kicked 10 min ago', 'nothing', temp=56, kicked=10)
go('off by itself', 'turn on', temp=55, mode_now='off'); go('turned off by a person, shower', 'nothing', temp=40, drop=9, mode_now='off', keep=False, quiet=300); go('silent 31 min', 'relink', temp=60, quiet=31); go('no reading', 'nothing', temp=-1)
N = dict(until=45, low=42)      # night, plenty of time
go('night, Boost at 44', 'nothing', temp=44, quick=True, quick_for=30, **N, **P); go('night, Boost reaches 45', 'end quick boost', temp=45, quick=True, quick_for=30, **N, **P); go('night, normal from 45', 'nothing', temp=45, heating=True, **N); go('night, 46 before 9 pm rule would boost', 'nothing', temp=46, heating=True, **N); go('night, shower', 'quick boost', temp=57, drop=3, **N); go('night, second shower from 50', 'quick boost', temp=47, drop=3, heating=True, **N); go('night, fell to 42', 'quick boost', temp=42, heating=True, **N)
go('cold night, falling behind', 'quick boost', temp=49, heating=True, until=52.5, low=49.5); go('cold night, Boost goes past 45', 'nothing', temp=46, quick=True, quick_for=30, until=50, low=47, **P)
import re
def plan(hhmm, air, want):
    global bad; h, m = hhmm; pre = '{%% set left = ((390 - %d) %% 1440) / 60 %%}{%% set air = %s %%}' % (h * 60 + m, air); u = float(ev(pre + R.MAIN['variables']['until'])); l = float(ev(pre + '{%% set until = %s %%}' % u + R.MAIN['variables']['low'])); ok = (u, l) == want; bad += not ok; print('ok ' if ok else 'BAD', '%d:%02d' % hhmm, air, 'outside -> Boost to', u, 'starts at', l)
plan((20, 59), 14, (52, 48)); plan((21, 0), 14, (45, 42)); plan((1, 30), 14, (45, 42)); plan((1, 30), 1, (45, 42)); plan((3, 30), 1, (50.4, 47.4)); plan((4, 30), 14, (48, 45)); plan((6, 15), 14, (57, 54)); plan((6, 30), 14, (52, 48)); plan((3, 30), -4, (51, 48))
have = dict(temp=59, high=60)
for k, x in R.MAIN['variables'].items():
    print(k, ev('{% set temp = 57 %}{% set high = 60 %}{% set left = 5 %}{% set air = 14 %}{% set until = 45 %}' + x))
sys.exit(bad)
