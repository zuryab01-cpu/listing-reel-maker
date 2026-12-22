import numpy as np,subprocess
from scipy.signal import lfilter,butter,fftconvolve
SR=44100;rng=np.random.default_rng(5)
f=lambda n:440*2**((n-69)/12)
def lp(x,c,o=2):b,a=butter(o,min(.99,c/(SR/2)));return lfilter(b,a,x)
def hp(x,c,o=2):b,a=butter(o,c/(SR/2),'high');return lfilter(b,a,x)
def env(n,a,d,s=0,r=.05):
    t=np.arange(n)/SR;e=np.minimum(1,t/max(a,1e-4))*(s+(1-s)*np.exp(-t/d));k=min(n,int(r*SR));e[-k:]*=np.linspace(1,0,k);return e
def piano(n,L,v=1):
    N=int(L*SR);t=np.arange(N)/SR;x=0;F=f(n)
    for h in range(1,9):
        fh=F*h*np.sqrt(1+.0004*h*h)
        if fh<12000:x=x+np.sin(2*np.pi*fh*t+rng.random()*6)*(h**-1.35)*np.exp(-t*(.9+.55*h)*(F/260)**.35)
    ham=lp(rng.normal(size=N),2500)*np.exp(-t*90)*.05
    return (x+ham)*env(N,.003,99,1,.12)*v*.35
def epiano(n,L,v=1):
    N=int(L*SR);t=np.arange(N)/SR;F=f(n)
    return np.sin(2*np.pi*F*t+1.6*np.exp(-t*4)*np.sin(2*np.pi*F*t)+.35*np.exp(-t*14)*np.sin(2*np.pi*F*14*t))*env(N,.004,1.3,0,.1)*v*.32
def pad(n,L,v=1,c=1400):
    N=int(L*SR);t=np.arange(N)/SR;x=np.zeros(N)
    for d in(-.09,-.04,.03,.08):x+=2*((f(n+d)*t+rng.random())%1)-1
    return lp(x,c)*np.minimum(1,t/.7)*np.minimum(1,(L-t)/.7)*v*.06
def pluck(n,L,v=1):
    N=int(L*SR);t=np.arange(N)/SR;F=f(n);x=np.zeros(N)
    for h in range(1,12):
        if F*h<14000:x+=np.sin(2*np.pi*F*h*t)/h*np.exp(-t*(3+1.8*h))
    return x*env(N,.002,99,1,.04)*v*.3
def bass(n,L,v=1):
    N=int(L*SR);t=np.arange(N)/SR;F=f(n)
    return np.tanh(1.5*(np.sin(2*np.pi*F*t)+.35*np.sin(4*np.pi*F*t)+.12*np.sin(6*np.pi*F*t)))*env(N,.006,.9,.45,.05)*v*.42
def kick(v=1):
    N=int(.32*SR);t=np.arange(N)/SR;return np.tanh(1.8*np.sin(2*np.pi*(48*t+9*(1-np.exp(-t*32)))*1.0))*np.exp(-t*11)*v*.75
def snare(v=1):
    N=int(.24*SR);t=np.arange(N)/SR;return (hp(rng.normal(size=N),1400)*np.exp(-t*20)*.32+np.sin(2*np.pi*190*t)*np.exp(-t*28)*.4)*v
def clap(v=1):
    N=int(.3*SR);t=np.arange(N)/SR;b,a=butter(2,[900/(SR/2),4200/(SR/2)],'band');n=lfilter(b,a,rng.normal(size=N))
    return n*(np.exp(-t*17)+sum(np.where(t>d,np.exp(-(t-d)*130),0) for d in(0,.011,.022)))*v*.38
def hat(v=1,o=0):
    N=int((.22 if o else .06)*SR);t=np.arange(N)/SR;return hp(rng.normal(size=N),7500,4)*np.exp(-t*(16 if o else 70))*v*.22
def ir(L=2.2):
    N=int(L*SR);t=np.arange(N)/SR;return np.stack([lp(rng.normal(size=N),5500)*np.exp(-t*3.2)*np.minimum(1,t/.012) for _ in 2*[0]],1)*.022
class Mix:
    def __init__(s,bpm,bars):s.b=60/bpm;s.n=int(round(bars*4*s.b*SR));s.dry=np.zeros((s.n,2));s.wet=np.zeros((s.n,2));s.duck=np.zeros((s.n,2))
    def add(s,x,beat,pan=0,w=.2,duck=False):
        i=np.arange(len(x))+int(round(beat*s.b*SR));i%=s.n   # wraps, so the loop is seamless
        g=np.array([np.cos((pan+1)*np.pi/4),np.sin((pan+1)*np.pi/4)])*1.3;y=x[:,None]*g
        np.add.at(s.duck if duck else s.dry,i,y);np.add.at(s.wet,i,y*w)
    def out(s,name,kicks=(),depth=.5):
        g=np.ones(s.n);k=int(.30*SR);sh=1-depth*(1-np.linspace(0,1,k))**1.6
        for b in kicks:
            i=(np.arange(k)+int(b*s.b*SR))%s.n;g[i]=np.minimum(g[i],sh)
        R=ir();w=np.zeros_like(s.wet)
        for c in(0,1):
            z=fftconvolve(s.wet[:,c],R[:,c]);
            for j in range(0,len(z),s.n):q=z[j:j+s.n];w[:len(q),c]+=q
        x=(s.duck+w)*g[:,None]+s.dry
        x=np.concatenate([x,x]);x=np.stack([hp(x[:,c],32) for c in(0,1)],1)[s.n:]
        x=np.tanh(x/np.percentile(abs(x),99.7)*.95)*.89
        open('/tmp/m.raw','wb').write((x*32767).astype('<i2').tobytes())
        subprocess.run(['ffmpeg','-loglevel','error','-y','-f','s16le','-ar','44100','-ac','2','-i','/tmp/m.raw','-c:a','libmp3lame','-b:a','160k',f'site2/music/{name}.mp3'],check=True)
        print(name,s.n/SR,'s')
hum=lambda a=.012:rng.normal()*a
# 1. Golden hour: warm, relaxed, 92 bpm
m=Mix(92,16);ch=[([53,57,60,64,67],41),([52,55,59,62,67],40),([50,53,57,60,64],38),([48,55,58,62,64],36)]*2+[([53,57,60,64,69],41),([55,59,62,65,69],43),([52,55,59,62,67],40),([57,60,64,67,71],45)]*2
mel={0:[(0,76),(1.5,74),(2.5,72)],2:[(0,69),(1,72),(2.5,76)],3:[(1,74),(3,72)],4:[(0,76),(1.5,79),(2.5,76)],6:[(0,77),(1.5,76),(3,72)],8:[(0,81),(1.5,79),(3,76)],9:[(0,77),(2,74)],10:[(.5,74),(1.5,76),(2.5,79)],11:[(0,76)],12:[(0,81),(1.5,84),(3,79)],13:[(0,81),(1.5,77)],14:[(0,79),(1.5,76),(2.5,74)],15:[(0,76),(2,72)]}
for i,(c,b) in enumerate(ch):
    B=i*4
    for j,n in enumerate(c):
        m.add(epiano(n,2.2,.62),B+j*.03+hum(),(j-2)*.25,.35,True);m.add(epiano(n,1.2,.42),B+2.5+hum(),(j-2)*.25,.35,True);m.add(pad(n,4*m.b+.6,.8),B,(j-2)*.3,.4,True)
    for o,L in((0,1.4),(1.75,.5),(2.5,1.0)):m.add(bass(b if o<2.5 else b+(12 if i%2 else 0),L*m.b,.85),B+o,0,0,True)
    for o,n in mel.get(i,[]):m.add(piano(n,1.9,.75),B+o+hum(),.18,.6,True)
    if i>=2:
        for o in(0,1.75,2.5):m.add(kick(.8),B+o,0,.02)
        for o in(1,3):m.add(snare(.62),B+o+.01,.05,.18)
        for o in range(8):m.add(hat(.55 if o%2 else .85),B+o/2+(.05 if o%2 else 0),.3,.05)
m.out('golden-hour',[i*4+o for i in range(2,16) for o in(0,2.5)],.35)
# 2. Open house: bright, upbeat, 120 bpm
m=Mix(120,24);ch=[([60,64,67,71],36),([59,62,67,69],43),([57,60,64,67],45),([57,60,65,69],41)]*6
arp=[0,2,1,3,2,1,3,2]
for i,(c,b) in enumerate(ch):
    B=i*4;full=4<=i<20 or i>=20;br=12<=i<16
    for j,n in enumerate(c):
        m.add(pad(n,4*m.b+.5,.9,2200),B,(j-1.5)*.4,.35,True)
        if full and not br:
            for o in(.5,1.5,2.5,3.5):m.add(piano(n+12,.45,.42),B+o,(j-1.5)*.3,.3,True)
        if br or i<4:m.add(piano(n+(12 if j else 0),2.0,.6),B,(j-1.5)*.3,.5,True)
    for o in range(16 if full else 8):
        n=c[arp[o%8]]+12+(12 if o%8 in(3,6) else 0);m.add(pluck(n,.5,.5 if o%4 else .72),B+(o/4 if full else o/2),.5*np.sin(o),.45,True)
    if i>=2 and not br:
        for o in range(4):m.add(bass(b,.42*m.b,.9),B+o+.5,0,0,True)
        m.add(bass(b,.4*m.b,.6),B,0,0,True)
    if i>=4 and not br:
        for o in range(4):m.add(kick(1),B+o);m.add(hat(.8,1),B+o+.5,.2,.04)
        for o in(1,3):m.add(clap(.9),B+o,0,.25)
        for o in range(16):m.add(hat(.35),B+o/4,-.3)
    if i in(3,15):
        N=int(4*m.b*SR);t=np.linspace(0,1,N);m.add(hp(rng.normal(size=N),1800)*t**2.5*.13,B,0,.4)
        for o in range(8):m.add(snare(.25+.05*o),B+2+o/4,0,.1)
m.out('open-house',[i*4+o for i in range(4,24) if not 12<=i<16 for o in range(4)],.62)
# 3. Estate: slow, cinematic piano and strings, 76 bpm
m=Mix(76,12);ch=[([50,57,62,66,69],38),([47,54,59,62,66],35),([43,50,59,62,67],31),([45,52,57,61,64],33)]*3
mel={0:[(0,78),(3,76)],1:[(0,74),(2,73),(3,74)],2:[(0,71),(2,74)],3:[(0,73),(2,76)],4:[(0,81),(3,78)],5:[(0,78),(2,76),(3,74)],6:[(0,79),(2,78),(3,74)],7:[(0,76),(2,73)],8:[(0,86),(2,85),(3,81)],9:[(0,83),(2,81),(3,78)],10:[(0,79),(1,78),(2,79),(3,83)],11:[(0,81),(2,76)]}
for i,(c,b) in enumerate(ch):
    B=i*4;a=[0,1,2,3,4,3,2,1]
    for o in range(8):m.add(piano(c[a[o]]+(12 if a[o]>1 else 0),2.6,.42+.1*(o==0)),B+o/2+hum(.015),(a[o]-2)*.2,.55)
    for j,n in enumerate(c):m.add(pad(n,4*m.b+.7,.75+.5*(i>=4)+.3*(i>=8),1100+700*(i>=4)),B,(j-2)*.35,.6)
    m.add(bass(b+12 if b<34 else b,3.8*m.b,.55),B)
    for o,n in mel[i]:m.add(piano(n,3,.85),B+o+hum(.015),.12,.8)
    if i>=4:m.add(lp(kick(.9),160),B,0,.5);m.add(lp(kick(.5),160),B+2.5,0,.5)
    if i>=8:
        for o in(1,3):m.add(lp(snare(.6),2500),B+o,0,.9)
m.out('estate')
