#!/usr/bin/env python3
"""Small public feeds for the panel: the Bureau of Meteorology's own public download service, Geoscience Australia, Emergency Victoria, NOAA, the space station, sea temperature, birds and holidays.
Distances are worked out here, so the house's position never leaves the house."""
import datetime as D,io,json,math as m,os,re,urllib.error,urllib.request,xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo
Z=ZoneInfo('Australia/Melbourne'); H=os.path.dirname(os.path.abspath(__file__)); BOM='ftp://ftp.bom.gov.au/anon/gen/fwo/'
def raw(u): return urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0 home-panel'}) if u[:4]=='http' else u,timeout=40).read()
def home():
    f=H+'/home.json'      # your position, as [latitude, longitude]. Stays on this computer
    return json.load(open(f))
def km(a,b):
    p,q=m.radians(a[0]),m.radians(b[0]); return 12742*m.asin(m.sqrt(m.sin((p-q)/2)**2+m.cos(p)*m.cos(q)*m.sin(m.radians(a[1]-b[1])/2)**2))
def station():
    best=None; me=home()
    for s in ET.fromstring(raw(BOM+'IDV60920.xml')).iter('station'):
        e={x.get('type'):x.text for x in s.iter('element')}
        if not all(k in e for k in('air_temperature','rainfall','wind_spd_kmh')): continue
        d=km(me,(float(s.get('lat')),float(s.get('lon'))))
        if best is None or d<best[0]: best=(d,s.get('description') or s.get('stn-name'),e)
    d,n,e=best; g=lambda k:float(e[k]) if e.get(k) not in(None,'') else None
    return dict(name=n,km=round(d),temp=g('air_temperature'),feels=g('apparent_temp'),rain=g('rainfall'),rain24=g('rainfall_24hr'),wind=g('wind_spd_kmh'),gust=g('maximum_gust_kmh'),dir=e.get('wind_dir'),hum=g('rel-humidity'),hi=g('maximum_air_temperature'),lo=g('minimum_air_temperature'),press=g('msl_pres'))
def forecast():
    o=[]
    for a in ET.fromstring(raw(BOM+'IDV10450.xml')).iter('area'):
        if a.get('type') not in('metropolitan','location') : continue
        for p in a.iter('forecast-period'):
            t={x.get('type'):x.text for x in list(p.iter('text'))+list(p.iter('element'))}; d=p.get('start-time-local','')[:10]; r=next((x for x in o if x['d']==d),None)
            if r is None: r=dict(d=d); o.append(r)
            u=re.search(r'protection (.+?) to (.+?),.*reach (\d+) \[(.+?)\]',t.get('uv_alert') or '')
            for k,v in dict(text=t.get('forecast'),fire=t.get('fire_danger'),uv=int(u[3]) if u else None,uvname=u[4] if u else None,uvfrom=u[1] if u else None,uvto=u[2] if u else None,hi=int(t['air_temperature_maximum']) if t.get('air_temperature_maximum') else None,lo=int(t['air_temperature_minimum']) if t.get('air_temperature_minimum') else None,prob=int(t['probability_of_precipitation'].strip('%')) if t.get('probability_of_precipitation') else None,mm=t.get('precipitation_range')).items():
                if v is not None and r.get(k) is None: r[k]=v
    return sorted(o,key=lambda r:r['d'])[:7]
def warnings():
    o=[]; seen=set()
    for l in raw(BOM).decode('latin1').splitlines():
        f=l.split()[-1]; k=re.match(r'(IDV2\d{4})\.txt$',f)
        if not k or k[1] in seen: continue
        seen.add(k[1]); t=raw(BOM+f).decode('latin1'); w=re.search(r'^.*\bWarning\b.*$',t,re.M)
        where=re.search(r'\n\s*for (.+?)\.\s*\n',t,re.S); where=re.sub(r'\s+',' ',where[1]) if where else ''
        if w and 'cancel' not in t[:900].lower() and (not where or re.search('central|melbourne|all of|victoria|port phillip',where,re.I)): o.append((re.sub(r'\s+',' ',w[0]).strip()+(' for '+where if where else ''))[:160])
    return list(dict.fromkeys(o))[:4]
def quake():
    d=json.loads(raw('https://earthquakes.ga.gov.au/geoserver/earthquakes/wfs?service=WFS&request=getfeature&typeNames=earthquakes:earthquakes_seven_days&outputFormat=application/json&CQL_FILTER=display_flag=%27Y%27'))['features']; me=home()
    a=[dict(km=round(km(me,(p['latitude'],p['longitude']))),mag=round(float(p['preferred_magnitude']),1),where=p['description'],at=p['epicentral_time']) for p in (f['properties'] for f in d) if p.get('preferred_magnitude')]
    return min((x for x in a if x['km']<1000),key=lambda x:x['km'],default={})
def fires():
    d=json.loads(raw('https://data.emergency.vic.gov.au/Show?pageId=getIncidentJSON')); d=d.get('results',d) if isinstance(d,dict) else d; me=home()
    a=[dict(km=round(km(me,(float(x['latitude']),float(x['longitude'])))),what=(x.get('category2') or x.get('incidentType') or '').capitalize(),where=(x.get('incidentLocation') or '').title(),state=x.get('incidentStatus')) for x in d if x.get('category1')=='Fire' and x.get('latitude') and x.get('incidentStatus')!='Safe']
    a.sort(key=lambda x:x['km']); return dict(near=[x for x in a if x['km']<=30][:3],count=sum(x['km']<=30 for x in a),state=len(a))
def points(g):
    if not g: return
    if g.get('type')=='GeometryCollection':
        for x in g['geometries']: yield from points(x)
    else:
        def walk(c):
            if c and isinstance(c[0],(int,float)): yield c[1],c[0]
            else:
                for x in c: yield from walk(x)
        yield from walk(g.get('coordinates') or [])
def alerts():
    """Official VicEmergency warnings within 50 km or for the whole state. Nothing medical."""
    import gzip
    b=urllib.request.urlopen(urllib.request.Request('https://emergency.vic.gov.au/public/osom-geojson.json',headers={'User-Agent':'Mozilla/5.0 home-panel','Accept-Encoding':'gzip'}),timeout=40).read(); b=gzip.decompress(b) if b[:2]==b'\x1f\x8b' else b
    me=home(); o=[]; other=[]
    for f in json.loads(b)['features']:
        p=f['properties']; k=p.get('feedType'); c=str(p.get('category2') or '')
        if k not in('warning','incident') or re.search('medical|health|planned burn|total fire ban',c+' '+str(p.get('category1')),re.I): continue
        d=min((km(me,q) for q in points(f.get('geometry'))),default=9999)
        if k=='warning' and (d<=50 or p.get('statewide')=='Y'): o.append(dict(level=p.get('category1'),what=(p.get('cap') or {}).get('event') if isinstance(p.get('cap'),dict) else c,where=p.get('location'),km=round(d),do=p.get('action')))
        if k=='incident' and d<=15 and 'fire' not in c.lower(): other.append(dict(what=c or p.get('category1'),where=str(p.get('location') or '').title(),km=round(d)))
    rank={'Emergency Warning':0,'Watch and Act':1}; o.sort(key=lambda x:(rank.get(x['level'],2),x['km'])); other.sort(key=lambda x:x['km']); return dict(warn=o[:4],other=other[:3])
def aurora():
    now=D.datetime.now(D.timezone.utc).replace(tzinfo=None); f=[(D.datetime.fromisoformat(x['time_tag']),float(x['kp'])) for x in json.loads(raw('https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json'))]
    return dict(now=[k for t,k in f if t<=now][-1],peak=max((k for t,k in f if now-D.timedelta(hours=3)<=t<=now+D.timedelta(hours=48)),default=None))
def sunvec(jd):
    n=jd-2451545.0; g=m.radians(357.528+.9856003*n); l=m.radians(280.46+.9856474*n+1.915*m.sin(g)+.02*m.sin(2*g)); e=m.radians(23.439); return (m.cos(l),m.cos(e)*m.sin(l),m.sin(e)*m.sin(l))
def sea(): return json.loads(raw('https://marine-api.open-meteo.com/v1/marine?latitude=-38.1&longitude=144.9&current=sea_surface_temperature,wave_height&timezone=Australia%2FMelbourne'))['current']
def birds():
    n=D.datetime.now(Z); d=json.loads(raw(f'https://biocache-ws.ala.org.au/ws/occurrences/search?q=class:Aves&lat=-37.8&lon=145.0&radius=25&fq=month:{n.month}&pageSize=0&facets=vernacularName&flimit=6&fsort=count')); return [x['label'] for x in d['facetResults'][0]['fieldResult'] if x['label']][:5]
def holiday():
    for h in json.loads(raw('https://date.nager.at/api/v3/NextPublicHolidays/AU')):
        if h['global'] or 'AU-VIC' in (h.get('counties') or []): return dict(d=h['date'],name=h['localName'])
def sport():
    """Man United (every competition) and Formula 1 dates, for "next" and "last" on the calendar page. owner, 26 Dec 2026: never show scores, so they are dropped here and never reach the panel."""
    now=D.datetime.now(D.timezone.utc); o=dict(mu=[],f1=[]); cup={'CL':'Champions League','EL':'Europa League','FA':'FA Cup','LC':'League Cup'}
    for e in raw('https://ics.fixtur.es/v2/manchester-united.ics').decode().replace('\r','').replace('\n ','').split('BEGIN:VEVENT')[1:]:
        d=re.search(r'^DTSTART[^:]*:(\d{8})(?:T(\d{6})Z?)?',e,re.M); s=re.search(r'^SUMMARY:(.*)',e,re.M)
        if not d or not s: continue
        t=D.datetime.strptime(d[1]+(d[2] or '120000'),'%Y%m%d%H%M%S').replace(tzinfo=D.timezone.utc)
        if t<now-D.timedelta(days=120): continue
        s=re.sub(r'\s*\([^)]*\d[^)]*\)','',s[1].replace('\\','')).strip(); c=re.search(r'\s*\[(.+?)\]',s); s=re.sub(r'\s*\[.+?\]','',s); h,_,w=s.partition(' - ')
        if 'Manchester United' not in (h,w): continue
        o['mu'].append(dict(t=int(t.timestamp()*1000),vs=re.sub(r'^AFC | FC$','',w if h=='Manchester United' else h),home=h=='Manchester United',cup=cup.get(c[1],c[1]) if c else '',tbc=not d[2]))
    for y in (now.year,now.year+1):
        try: R=json.loads(raw(f'https://raw.githubusercontent.com/sportstimes/f1/main/_db/f1/{y}.json'))['races']
        except urllib.error.HTTPError as e:
            if e.code==404: continue   # next year's calendar is not out yet
            raise
        for x in R:
            g=x['sessions'].get('gp') or x['sessions'].get('race')
            if g and not x.get('canceled'): o['f1'].append(dict(t=int(D.datetime.fromisoformat(g.replace('Z','+00:00')).timestamp()*1000),name=x['name'],where=x['location'],tbc=bool(x.get('tbc'))))
    if not o['mu'] or not o['f1']: raise ValueError('a fixture list came back empty')
    ms=now.timestamp()*1000
    for k in o:   # the last two and the next eight are all the panel needs
        o[k].sort(key=lambda x:x['t']); n=sum(x['t']<ms for x in o[k]); o[k]=o[k][max(n-2,0):n+8]
    return o
def build(cached):
    o={}
    for k,age,f,keep in(('station',800,station,7200),('forecast',3000,forecast,86400),('warnings',1500,warnings,7200),('quake',3500,quake,86400),('fires',800,fires,3600),('alerts',600,alerts,3600),('aurora',3500,aurora,14400),('sea',3500,sea,14400),('birds',6*86400,birds,30*86400),('holiday',86000,holiday,20*86400),('sport',6*3600,sport,30*86400)):
        v,a=cached(k,age,f); o[k]=v if a<keep else None
    return o
