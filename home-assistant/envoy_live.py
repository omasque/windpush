#!/usr/bin/env python3
"""Runs inside Home Assistant every 10 s. Live watts from the Envoy on the home network; day totals from home_solar.json.
If the Envoy does not answer, the last 15-minute numbers are used and "live" is false. Read-only."""
import json,os,ssl,time,urllib.request
C='/config/'
try: o=json.load(open(C+'home_solar.json'))
except Exception: o={}
o['live']=False
try:
    r=urllib.request.Request('https://envoy.local/ivp/livedata/status',headers={'Authorization':'Bearer '+open(C+'envoy.key').read().strip()})
    m=json.load(urllib.request.urlopen(r,timeout=6,context=ssl._create_unverified_context()))['meters']   # the Envoy signs its own certificate
    if time.time()-m['last_update']<180:
        w=lambda k:round(m[k]['agg_p_mw']/1000)
        o.update(solar=max(0,w('pv')),home=w('load'),grid=w('grid'),battery=m['soc'],battery_flow=-w('storage'),at=m['last_update'],live=True)
    o['grid_on']=m.get('main_relay_state')==1; o['reserve']=m.get('backup_soc')
except Exception: pass
# Panels and battery health change slowly: ask every 5 minutes, keep the answer in a file.
F=C+'envoy_slow.json'
try: o.update(json.load(open(F)))
except Exception: pass
if o['live'] and (not os.path.exists(F) or time.time()-os.path.getmtime(F)>300):
    try:
        def get(u): return json.load(urllib.request.urlopen(urllib.request.Request('https://envoy.local'+u,headers=r.headers),timeout=4,context=ssl._create_unverified_context()))
        inv=get('/api/v1/production/inverters'); bat=[d for g in get('/ivp/ensemble/inventory') if g.get('type')=='ENCHARGE' for d in g['devices']]
        now=time.time()
        q=dict(panels=[i['lastReportWatts'] if now-i['lastReportDate']<3600 else 0 for i in inv],panel_best=[i['maxReportWatts'] for i in inv],batteries=[dict(full=b['percentFull'],temp=b['temperature'],ok=bool(b['communicating'])) for b in bat])
        json.dump(q,open(F+'.tmp','w')); os.replace(F+'.tmp',F); o.update(q)
    except Exception: pass
print(json.dumps(o))
