#!/usr/bin/env python3
"""What is in the sky tonight, worked out here from the house's position. Planets and the moon: PyEphem. Satellites: Celestrak orbits. Asteroids: NASA JPL. Comets: COBS. Aurora and flares: NOAA."""
import datetime as D,json,math as m,time
import ephem
from niche import home,raw,sunvec
DIR=['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW']; way=lambda a:DIR[round(m.degrees(a)/22.5)%16] if not isinstance(a,int) else DIR[round(a/22.5)%16]
deg=lambda a:round(m.degrees(a)); ts=lambda d:int(ephem.Date(d).datetime().replace(tzinfo=D.timezone.utc).timestamp())
def here(t=None):
    la,lo=home(); o=ephem.Observer(); o.lat=str(la); o.lon=str(lo); o.elevation=60; o.date=ephem.Date(t) if t else ephem.now(); return o
# International Meteor Organization working list: name, peak month and day, rate at best, radiant RA and Dec in degrees, speed
SHOWERS=[('Quadrantids',1,4,80,230,49,41),('Alpha Centaurids',2,8,6,210,-59,58),('Gamma Normids',3,14,6,239,-50,56),('Lyrids',4,22,18,271,34,49),('Pi Puppids',4,23,5,110,-45,18),('Eta Aquariids',5,6,50,338,-1,66),('Southern Delta Aquariids',7,30,25,340,-16,41),('Alpha Capricornids',7,30,5,307,-10,23),('Perseids',8,12,100,48,58,59),('Orionids',10,21,20,95,16,66),('Southern Taurids',11,5,7,52,15,27),('Leonids',11,17,10,152,22,71),('Phoenicids',12,2,5,18,-53,18),('Puppid-Velids',12,7,10,123,-45,40),('Geminids',12,14,150,112,33,35),('Ursids',12,22,10,217,76,33)]
DEEP=[('Southern Cross',187,-59.7,'Eye'),('Orion',83.8,-1,'Eye'),('Sirius',101.3,-16.7,'Eye'),('Canopus',96,-52.7,'Eye'),('Pleiades, the Seven Sisters',56.8,24.1,'Eye'),('Orion Nebula',83.8,-5.4,'Binoculars'),('Large Magellanic Cloud',80.9,-69.8,'Eye, dark sky'),('Small Magellanic Cloud',13.2,-72.8,'Eye, dark sky'),('Carina Nebula',161.3,-59.9,'Binoculars'),('Jewel Box',193.4,-60.4,'Binoculars'),('Omega Centauri',201.7,-47.5,'Binoculars'),('47 Tucanae',6,-72.1,'Binoculars'),('Scorpius',250,-33,'Eye'),('Heart of the Milky Way',266.4,-29,'Eye, dark sky'),('Andromeda Galaxy',10.7,41.3,'Binoculars')]
PL=[ephem.Mercury,ephem.Venus,ephem.Mars,ephem.Jupiter,ephem.Saturn,ephem.Uranus,ephem.Neptune]
def fixed(ra,dec):
    b=ephem.FixedBody(); b._ra=m.radians(ra); b._dec=m.radians(dec); b._epoch=ephem.J2000; return b
def night():
    """Start and end of darkness for tonight, or the night under way."""
    o=here(); s=ephem.Sun(); o.horizon='-12'; s.compute(o)
    try:
        e=o.next_rising(s,use_center=True); p=here(e); p.horizon='-12'; return p.previous_setting(ephem.Sun(),use_center=True),e
    except Exception: return o.date,o.date+.35
def best(b,a,e):
    """Highest point while it is dark."""
    o=here(); r=None
    for i in range(49):
        o.date=a+(e-a)*i/48; b.compute(o)
        if r is None or b.alt>r[0]: r=(float(b.alt),float(b.az),ephem.Date(o.date))
    return dict(at=ts(r[2]),alt=deg(r[0]),way=way(r[1]))
def bodies():
    a,e=night(); o=here(); out=[]
    def row(b,n):
        b.compute(o); r=dict(n=n,ra=round(m.degrees(b.ra),2),dec=round(m.degrees(b.dec),2),alt=deg(b.alt),az=deg(b.az),way=way(b.az),mag=round(b.mag,1),con=ephem.constellation(b)[1])
        for k,f in(('rise',o.next_rising),('set',o.next_setting),('top',o.next_transit)):
            try: r[k]=ts(f(type(b)()))
            except Exception: pass
        t=type(b)(); r['best']=best(t,a,e); return r
    for c in PL: out.append(row(c(),c.__name__))
    mo=ephem.Moon(); r=row(mo,'Moon'); r['lit']=round(mo.phase); r['new']=ts(ephem.next_new_moon(o.date)); r['full']=ts(ephem.next_full_moon(o.date)); r['km']=round(mo.earth_distance*149597870.7)
    s=ephem.Sun(); s.compute(o); deep=[]
    for n,ra,dec,how in DEEP:
        b=best(fixed(ra,dec),a,e)
        if b['alt']>=15: deep.append(dict(n=n,how=how,**b))
    deep.sort(key=lambda d:d['at']); return dict(planets=out,moon=r,sun=dict(ra=round(m.degrees(s.ra),2),dec=round(m.degrees(s.dec),2),alt=deg(s.alt)),dark=[ts(a),ts(e)],deep=deep,at=int(time.time()),pos=[round(x,1) for x in home()])
def meteors():
    now=ephem.now(); y=now.datetime().year; o=[]
    for n,mo,d,z,ra,dec,v in SHOWERS:
        p=ephem.Date((y,mo,d,12)); p=p if p>now-2 else ephem.Date((y+1,mo,d,12)); q=here(p); q.horizon='-12'
        try: a=q.previous_setting(ephem.Sun(),use_center=True) if False else q.next_setting(ephem.Sun(),use_center=True)
        except Exception: continue
        if a-p>.6: a=ephem.Date(a-1)
        q.date=a; e=q.next_rising(ephem.Sun(),use_center=True); b=best(fixed(ra,dec),a,e); q.date=b and ephem.Date(D.datetime.fromtimestamp(b['at'],D.timezone.utc).replace(tzinfo=None)); k=ephem.Moon(); k.compute(q)
        seen=round(z*max(0,m.sin(m.radians(b['alt'])))*(1-.7*(k.phase/100 if k.alt>0 else 0)))
        o.append(dict(n=n,t=ts(p),rate=seen,moon=round(k.phase),speed=v,**{'at':b['at'],'alt':b['alt'],'way':b['way']}))
    return sorted((x for x in o if x['alt']>5),key=lambda x:x['t'])[:6]
def meetings():
    """Planets and the moon close together in the next 60 days, at a time they are both up here in a dark or twilight sky."""
    names=[('Moon',ephem.Moon)]+[(c.__name__,c) for c in PL[:5]]; N={}; t0=ephem.Date(here().date); q=here()
    for k in range(60*36):
        q.date=t0+k/36; s=ephem.Sun(q)
        if s.alt>m.radians(-6): continue
        up=[(n,c(q)) for n,c in names]; up=[(n,b) for n,b in up if b.alt>m.radians(8)]; d=int(q.date-t0+.5-((t0+.5)%1)+1)
        for i in range(len(up)):
            for j in range(i+1,len(up)):
                x=m.degrees(ephem.separation(up[i][1],up[j][1])); key=(up[i][0],up[j][0])
                if x<(7 if up[i][0]=='Moon' else 4) and x<N.get(key,{}).get(d,(99,))[0]: N.setdefault(key,{})[d]=(x,ts(q.date),way(up[j][1].az),deg(up[j][1].alt))
    o=[]
    for (a,b),v in N.items():
        for d,x in v.items():
            if x[0]<=v.get(d-1,(99,))[0] and x[0]<v.get(d+1,(99,))[0]: o.append(dict(a=a,b=b,t=x[1],deg=round(x[0],1),way=x[2],alt=x[3]))
    return sorted(o,key=lambda x:x['t'])[:8]
def eclipses():
    """Next ones that happen while the sun or moon is up here."""
    o=[]; t=ephem.now(); sol=lun=0
    for _ in range(80):
        n=ephem.next_new_moon(t); f=ephem.next_full_moon(t)
        if sol<2:
            r=None
            for k in range(-36,37):
                q=here(n+k/144*1.0); s=ephem.Sun(q); mo=ephem.Moon(q); d=float(ephem.separation(s,mo)); lim=(s.size+mo.size)/2/206265
                if s.alt>0 and d<lim and (r is None or d<r[0]): r=(d,q.date,lim,s.size/206265)
            if r: o.append(dict(k='Sun',t=ts(r[1]),cover=min(100,round(100*(r[2]-r[0])/r[3])))); sol+=1
        if lun<2:
            r=None
            for k in range(-24,25):
                q=here(f+k/144); mo=ephem.Moon(q); g=ephem.Moon(); g.compute(q.date); s=ephem.Sun(); s.compute(q.date); d=m.pi-float(ephem.separation((g.g_ra,g.g_dec),(s.g_ra,s.g_dec)))
                px=m.asin(6378.1/(g.earth_distance*149597870.7)); um=1.02*(px+4.26e-5-s.size/2/206265); rad=g.size/2/206265; c=(um+rad-d)/(2*rad)
                if mo.alt>0 and c>.02 and (r is None or c>r[0]): r=(c,q.date)
            if r: o.append(dict(k='Moon',t=ts(r[1]),cover=min(100,round(100*r[0])))); lun+=1
        t=ephem.Date(max(n,t)+1)
        if sol>=2 and lun>=2: break
    return sorted(o,key=lambda x:x['t'])
def passes():
    from sgp4.api import Satrec,jday
    la,lo=map(m.radians,home()); o=[]
    for name,num in(('Space Station',25544),('Tiangong',48274),('Hubble',20580)):
        L=[x.strip() for x in raw(f'https://celestrak.org/NORAD/elements/gp.php?CATNR={num}&FORMAT=TLE').decode().splitlines()]; s=Satrec.twoline2rv(L[1],L[2]); t=D.datetime.now(D.timezone.utc); run=[]
        for i in range(4*1440*3):
            u=t+D.timedelta(seconds=20*i); jd,fr=jday(u.year,u.month,u.day,u.hour,u.minute,u.second); e,p,_=s.sgp4(jd,fr); th=m.radians((280.46061837+360.98564736629*(jd+fr-2451545.0))%360)+lo
            up=(m.cos(la)*m.cos(th),m.cos(la)*m.sin(th),m.sin(la)); ea=(-m.sin(th),m.cos(th),0); no=(-m.sin(la)*m.cos(th),-m.sin(la)*m.sin(th),m.cos(la)); d=[p[k]-6371*up[k] for k in range(3)]; R=m.sqrt(sum(x*x for x in d)); dot=lambda v:sum(d[k]*v[k] for k in range(3)); el=m.degrees(m.asin(dot(up)/R)); ok=False
            if el>12:
                q=sunvec(jd+fr); al=sum(p[k]*q[k] for k in range(3)); ok=(al>0 or m.sqrt(max(0,sum(x*x for x in p)-al**2))>6371) and m.degrees(m.asin(sum(q[k]*up[k] for k in range(3))))<-6
            if ok: run.append((el,u,m.degrees(m.atan2(dot(ea),dot(no)))%360))
            elif run:
                h=max(run)
                if h[0]>25: o.append(dict(n=name,at=int(run[0][1].timestamp()),end=int(run[-1][1].timestamp()),high=round(h[0]),a=DIR[round(run[0][2]/22.5)%16],b=DIR[round(h[2]/22.5)%16],c=DIR[round(run[-1][2]/22.5)%16]))
                run=[]
    return sorted(o,key=lambda x:x['at'])[:8]
def rocks():
    d=json.loads(raw('https://ssd-api.jpl.nasa.gov/cad.api?date-min=now&date-max=%2B30&dist-max=0.02&sort=date')); F=d['fields']; o=[]
    for r in d.get('data') or []:
        x=dict(zip(F,r)); size=1329000/m.sqrt(.14)*10**(-float(x['h'])/5) if x.get('h') else None
        o.append(dict(n=x['des'],t=int((float(x['jd'])-2440587.5)*86400),moons=round(float(x['dist'])*389.17,1),m=round(size) if size else None,kms=round(float(x['v_rel']))))
    return o[:6]
def comets():
    d=json.loads(raw('https://cobs.si/api/comet_list.api?is-observed=true&cur-mag=10'))['objects']; return [dict(n=x['fullname'],mag=float(x['current_mag'])) for x in sorted(d,key=lambda x:float(x['current_mag']))][:4]
def weather():
    f=json.loads(raw('https://services.swpc.noaa.gov/json/goes/primary/xray-flares-latest.json'))[0]; s=json.loads(raw('https://services.swpc.noaa.gov/json/solar-cycle/observed-solar-cycle-indices.json'))[-1]; return dict(flare=f.get('max_class') or f.get('current_class'),spots=round(s['ssn']))
def build(cached,W):
    o,_=cached('sky',500,bodies)
    for k,age,f in(('meteors',43000,meteors),('meets',43000,meetings),('eclipse',20*86400,eclipses),('sats',20000,passes),('rocks',20000,rocks),('comets',43000,comets),('sunwx',3500,weather)): v,a=cached('sky-'+k,age,f); o[k]=v if a<max(age*6,86400) else None
    try:
        h=W['hourly']; from zoneinfo import ZoneInfo; Z=ZoneInfo('Australia/Melbourne'); c=[v for t,v in zip(h['time'],h['cloud_cover']) if o['dark'][0]-1800<=D.datetime.fromisoformat(t).replace(tzinfo=Z).timestamp()<=o['dark'][1]]; o['cloud']=round(sum(c)/len(c)) if c else None
    except Exception: o['cloud']=None
    return o
