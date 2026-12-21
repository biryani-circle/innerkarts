"""Build the illustrated reference from the supplied frame extracts on macOS.
Run python3.11 docs/showdown/build-guide.py with ReportLab installed.
"""
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics as pm
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.utils import ImageReader
from pathlib import Path
import os
os.chdir(Path(__file__).resolve().parent)
for alias,file in [('reg','Arial'),('bold','Arial Bold'),('heavy','Arial Black'),('mono','Andale Mono')]:
 pm.registerFont(TTFont(alias,'/System/Library/Fonts/Supplemental/'+file+'.ttf'))
W,H=960,720
ink='#16243A';mid='#435671';muted='#607189';bg='#F6F8FC';white='#FFFFFF';accent='#4943BE';cool='#007167';pale='#E7E8FD';lime='#C8FA72'
pdf=Canvas('Showdown-guide.pdf',pagesize=(W,H),pageCompression=1)
pdf.setTitle('Sky Arena · Showdown | Kart scale, routes and weapons')
pdf.setAuthor('Inner Karts • gameplay study')
n=0
used=set()
def box(x,y,w,h,col,r=0):
 pdf.setFillColor(HexColor(col));pdf.roundRect(x,H-y-h,w,h,r,stroke=0,fill=1)
def line(x,y,u,v,c=mid,l=1):
 pdf.setLineWidth(l);pdf.setStrokeColor(HexColor(c));pdf.line(x,H-y,u,H-v)
def label(x,y,s,size=13,c=ink,f='reg',align='left',end=None):
 s=str(s);pdf.setFillColor(HexColor(c));pdf.setFont(f,size)
 width=pm.stringWidth(s,f,size)
 if align=='right':x-=width
 if align=='center':x-=width/2
 if x+width>W-19 or x<0 or (end and x+width>end):print('X!',n,s,x+width)
 pdf.drawString(x,H-y-size,s)
def para(x,y,w,s,size=14,c=mid,f='reg',lead=None):
 lead=lead or size*1.35
 for p in s.split('\n'):
  cur=''
  for word in p.split():
   if pm.stringWidth((cur+' '+word).strip(),f,size)>w:
    label(x,y,cur,size,c,f);y+=lead;cur=''
   cur=(cur+' '+word).strip()
  if cur:label(x,y,cur,size,c,f);y+=lead
 return y
def page(group,title,sub):
 global n
 if n:pdf.showPage()
 n+=1;pdf.bookmarkPage('p'+str(n));pdf.addOutlineEntry(title,'p'+str(n))
 box(0,0,W,H,bg);box(0,0,W,6,accent)
 label(36,23,'INNER KARTS    /    '+group.upper(),11,accent,'heavy')
 label(924,23,'SKY ARENA   /   SHOWDOWN      •      '+str(n).zfill(2),11,muted,'bold','right')
 label(35,44,title,29,ink,'heavy');para(37,90,884,sub,14,mid)
 line(36,679,924,679,'#DAE2EE')
 label(36,689,'K   Kart Scope     /     M   Arena Cam     /     A   Earlier match       •       Frame labels give elapsed seconds.',11,muted,'reg')
 label(924,689,'IMPLEMENTATION GUIDE     /     '+str(n).zfill(2),10,accent,'bold','right')
def frame(k,x,y,w,cap='',maxh=None):
 used.add(k)
 path='frames/'+k+'.jpg'
 iw,ih=ImageReader(path).getSize();h=w*ih/iw
 if maxh and h>maxh:w=w*maxh/h;h=maxh
 pdf.drawImage(path,x,H-y-h,w,h)
 if cap:
  box(x,y+h,w,27,ink)
  label(x+9,y+h+6,k[0]+' '+k[1:]+'s',10.5,lime,'bold')
  label(x+79,y+h+6,cap,10.5,white,'reg',end=x+w-4)
 return y+h+27
def pair(a,b,y=124):
 return max(frame(*[a[0],36,y,436,a[1]]),frame(b[0],488,y,436,b[1]))
def three(a,b,d,y=124):
 return max(frame(k,36+i*300,y,288,cap) for i,(k,cap) in enumerate([a,b,d]))
def part(x,y,w,title,body,sz=14):
 label(x,y,title,16,ink,'bold',end=x+w)
 bottom=para(x,y+26,w,body,sz)
 if bottom>675:print('overflow',n,title,bottom)
 return bottom
def note(y,title,body):
 box(36,y,888,663-y,pale,10)
 label(52,y+12,title,13,accent,'bold')
 bot=para(52,y+34,851,body,13.2,ink)
 if bot>661:print('note overflow',n,bot)
def table(y,widths,headers,rows,h=34,x=36,sz=13):
 assert sum(widths)+x<=925
 for i,row in enumerate([headers]+rows):
  left=x
  rh=29 if i==0 else h
  box(x,y,sum(widths),rh,ink if i==0 else white if i%2==1 else '#EBEFF7')
  for j,(txt,w) in enumerate(zip(row,widths)):
   end=para(left+10,y+(7 if i==0 else 8),w-20,txt,11 if i==0 else sz,white if i==0 else accent if j==0 else ink,'bold' if i==0 or j==0 else 'reg',lead=sz*1.23)
   if end>y+rh+1:print('table overflow',n,txt,end-(y+rh))
   left+=w
  y+=rh
 return y
def link(x,y,title,url):
 label(x,y,title,12,accent,'bold')
 pdf.linkURL(url,(x,H-y-17,x+pm.stringWidth(title,'bold',12),H-y+1),relative=0)
wiki='https://www.smashkartswiki.com/'
namu='https://namu.moe/w/Smash%20Karts'
cg='https://www.crazygames.com/game/smash-karts'
store='https://apps.apple.com/us/app/smashkarts-io/id1473010859'
season=wiki+'seasons/season-18-smashbucklers'
page('01   /   Study','Sky Arena – Showdown','A build guide for the existing Three.js game, based on three supplied recordings and the Kart Scope key log.')
frame('M2',36,126,603,'Arena Cam #1  •  The two flag decks, central crossing and elevated outside route')
label(664,131,'Start with scale',20,ink,'heavy')
para(664,172,253,'Keep one kart width fixed. Match the camera, build one striped lane, and drive it before sizing the rest of the arena.',15)
for i,(a,b) in enumerate([('121 px','moving kart at 1080p'),('28','uses matched to Space presses'),('10','distinct weapon types seen')]):
 y=296+i*75
 label(664,y,a,23,accent,'heavy');label(665,y+35,b,13,mid)
for i,(a,b,p) in enumerate([('02–06','Scale & driving',2),('07–10','Arena & CTF',7),('11–16','Weapons',11),('17–20','Build & verify',17)]):
 x=36+i*225;box(x,561,213,87,ink,9);label(x+14,575,a,12,lime,'bold');label(x+14,601,b,16,white,'bold');pdf.linkRect('', 'p'+str(p),(x,H-648,x+213,H-561),relative=0,thickness=0)
page('Scale   /   01','Measure the wheels before changing the mesh','The rear silhouette fills 7.4% of the screen near spawn and 6.3% during straight driving. Keep the aspect ratio fixed.')
pair(('K42.1','Near spawn  •  exclude the translucent protection bubble'),('K154.5','Open floor  •  no weapon mounted'))
table(413,[193,173,142,171,209],['FRAME  /  1920 × 1080','DARK X RANGE','WIDTH','BOTTOM ROW','INTERPRETATION'],[
['K 42.10','889–1030','142 px','727   /   67.3%','Near camera target'],
['K 98.60','894–1034','141 px','727   /   67.3%','Independent near view'],
['K 123.30','901–1021','121 px','644   /   59.6%','Striped lane'],
['K 154.50','892–1012','121 px','643   /   59.5%','Open floor']],30)
note(579,'Use a physical reference of one kart width, written as Wk','In public/js/world.js the wheel centers sit at ±1.15 with 0.42 wide tires. The outside span is 2.72 local units. Keep that scale, a 2.25 wheelbase and 0.46 tire radius for the first pass. The observed silhouette cannot determine a collision hull.')
page('Scale   /   02','Fit the chase camera','Preview the fitted framing with npm start, then open http://localhost:3000/?camera=reference and press Play.')
three(('K123.3','Use both sides of the lane'),('K123.5','Follow the yellow stripes'),('K123.7','Repeat as the angle changes'))
table(331,[208,99,100,90,110,130,151],['CAMERA','FOV Y','BACK','UP','PITCH ↓','WIDTH','TIRE BOTTOM'],[
 ['Current local at rest','70°','9.50','4.30','11.31°','246 px','763 px'],
 ['Preview near','60°','16.47','11.03','24.64°','142 px','727 px'],
 ['Preview moving','60°','19.83','11.17','24.64°','121 px','644 px']],30)
part(36,474,427,'How the estimate works','Treat the two edges and repeated stripes as perpendicular directions on a flat surface. Four lane frames give 60.1–60.7° vertical FOV. The preview fits the outside rear tires at those two camera distances.',13.5)
part(488,474,429,'How to verify it','Run node docs/showdown/check-scale.mjs from the project root. It projects the rear tire circles with Three.js. Capture a level 16:9 view at 1080p and aim within 6 px of the width and 12 px of the bottom row.',13.5)
note(585,'Keep the angles provisional','A centered lens, square pixels and a flat road are assumptions. The pitch and camera offsets are one working fit. The near-wall camera and spectator cameras need their own checks.')
page('Scale   /   03','Separate launch, braking and steering','Use velocity to tune the simulation. Screen motion also includes camera lag, changing perspective and steering.')
three(('K98.6','W down at 98.636 s'),('K99.1','A just ended, D about to start'),('K99.75','Camera follows the turn'))
table(330,[128,124,113,115],['LOCAL TEST','MOTOR','FORWARD','DISTANCE'],[[a,b,c,d] for a,b,c,d in [('0.25 s','7.50','4.74','0.51'),('0.50 s','15.00','11.94','2.64'),('1.00 s','24.00','23.49','12.18'),('1.25 s','24.00','23.95','18.13'),('2.00 s','13.50','14.94','33.04'),('3.25 s','0.00','0.11','40.96')]],29)
part(540,333,382,'Existing stepKart baseline','Hold W for 1.25 s at 60 Hz and coast for 2 s. Motor speed rises at 30 units/s². Actual forward speed trails it because grip filters velocity. The table gives local units and seconds.',13.3)
part(540,470,381,'Why this clip cannot settle launch time','The first W starts at 38.499 s during the countdown. At 98.636 s, A is still held and D follows at 99.114 s. Neither is a clean standing start.',13.3)
note(577,'Run three straight launches, then three stops','Keep the camera fixed. Hold W from rest for 3 s, coast for 3 s, then repeat with S braking. Compare crossing times at painted markers. Start with local coast 14, reverse cap 24 and direction change rate 50. Measure each independently.')
page('Scale   /   04','Keep the wheels, driver and hitbox separate','Use these three views to check the silhouette. Close camera views exaggerate whatever is nearest to the lens.')
three(('K51.8','Rear axle and seat'),('K107.4','Chassis beside a wall'),('M22','Rear view without a pickup'))
table(348,[192,202,494],['LOCAL PART','STARTING VALUE','HOW TO ADJUST'],[
 ['Main chassis','1.9 × 0.45 × 3.0','Keep the low chassis between exposed wheels. Front bumper ends near local z = 2.43. Measure the rear overhang independently.'],
 ['Tires and axle','0.92 diameter, 0.42 wide','Match the outside wheel span first. Scale the two axles together. Spin with signed distance divided by tire radius, and pivot the fronts with steer.'],
 ['Driver and weapon','Helmet top ≈ 2.33','The driver should remain readable behind the front-mounted weapon. Use a socket on the pitched body, separate from the camera’s pivot.'],
 ['Collision','Radius 1.3, height 1.5','The existing body test is a circle in plan view. Check the 2.5 kart separation against its 2.6 diameter. Keep the helmet and exhaust out of wall tests.']],55,sz=13)
note(607,'Wheel placement check','Start with front z = 1.15 and rear z = −1.10. Set the root on the road. Test hard steering on the flat and on both ramp transitions.')
page('Scale   /   05','Use the road as a ruler','Lane markers give a repeatable timing target even when the captured video does not show a speedometer.')
three(('K123.3','First stripe at row 348'),('K123.7','Same edge near row 410'),('K124.55','The edge reaches row 595'))
table(329,[146,173,196,373],['FRAME','LEADING ROW','FITTED INDEX','INPUT CONTEXT'],[
 ['123.300 s','348','14.73','End of a sustained W hold'],
 ['123.500 s','375','13.23','Short W tap from 123.446 to 123.552'],
 ['123.700 s','410','11.80','S pressed at 123.671'],
 ['123.900 s','452','10.31','S remains down until 123.960']],31)
part(36,502,427,'A short traversal benchmark','At x = 880, fit the yellow edges to row = h + m / (n − i) with i starting at zero. Column three gives n. The change of 4.42 stripe periods in 0.60 s is about 7.4 periods/s. Camera motion affects this result.',13)
part(488,502,428,'A practical first pass','Use 3.6 local units per repeat as a trial. At 24 units/s the local kart passes 6.67 repeats/s. Replay the same input changes and compare the edge positions. Adjust repeat length and camera lag before changing top speed.',13)
para(36,634,880,'Keep the test on the straight cut. Braking, steering and camera follow make this unsuitable as a direct measurement of maximum speed.',12.6,accent,'bold')
page('Arena   /   01','Block out the routes first','Plan view for the first playable pass. All coordinates and heights below are proposed tuning values in kart widths.')
# Schematic in kart-width units. Red and blue mirror around the center.
def xy(x,z):return (480+4.18*x,335+2.96*z)
def rect(x,z,w,d,col,r=2):
 u,v=xy(x-w/2,z-d/2);box(u,v,w*4.18,d*2.96,col,r)
def poly(pts,col):
 p=pdf.beginPath()
 for i,(x,y) in enumerate(pts):
  a,b=xy(x,y);(p.lineTo if i else p.moveTo)(a,H-b)
 p.close();pdf.setFillColor(HexColor(col));pdf.drawPath(p,stroke=0,fill=1)
box(36,127,888,406,ink,12)
for s,col,light,txt in [(-1,'#E75848','#FF9984','RED'),(1,'#0083BE','#40D0FB','BLUE')]:
 poly([(s*x,z) for x,z in [(0,-23),(27,-33),(60,-38),(78,-29),(84,-20),(84,20),(78,29),(60,38),(27,33),(0,23)]],'#FFBA60')
 rect(s*75,0,20,38,col,6)
 poly([(s*x,z) for x,z in [(65,-17),(65,17),(46,0)]],light)
 for z in (-15,-5,5,15):rect(s*69,z,3.8,5,ink,4)
 for a in [-1,1]:
  rect(s*31,a*48,62,7,'#8E67DA');rect(s*56,a*40,12,16,'#AD86F4')
  rect(s*73,a*23,13,9,light)
  poly([(s*x,a*z) for x,z in [(40,7),(58,22),(40,22)]],light)
  u,v=xy(s*56,a*29);pdf.setStrokeColor(HexColor('#FFF487'));pdf.setLineWidth(3);pdf.circle(u,H-v,12,stroke=1)
 rect(s*35,0,12,4,light)
 u,v=xy(s*55,0);pdf.setFillColor(HexColor(white));pdf.circle(u,H-v,7,stroke=0,fill=1)
 u,v=xy(s*76,0);label(u,v-6,txt,11,white,'heavy','center')
rect(0,0,26,96,'#8760D4',6);rect(0,0,50,27,'#AD86F4',2)
rect(0,0,28,36,'#9063E5')
for s in [-1,1]:
 rect(s*11,0,3,7,'#4F358E');rect(0,s*7,4,8,'#4F358E');rect(0,s*21,20,6,'#5D3AB0')
label(480,143,'OUTER BRIDGE',11,white,'bold','center')
label(480,496,'OUTER BRIDGE',11,white,'bold','center')
label(480,544,'SCHEMATIC    /    WHITE DOTS = FLAGS     •     GOLD RINGS = FLOOR EMBLEMS     •     AXES COMPRESSED',10,muted,'bold','center')
note(573,'Set the origin at the center crossing. Use +x toward blue and +z toward the near bridge.','Start with flags at x = ±55, orange floor at y = 0, flag tops at 2 Wk and the crossing at 3 Wk. Reserve the far end of each base for columns. Mirror the visible side to start. The hidden geometry, elevations and absolute scale remain uncertain.')
page('Arena   /   02','Build a base from the inside out','Use a single mirrored definition for surfaces, collision, minimap and navigation. Work in Wk and multiply by 2.72 once.')
pair(('K45.1','Red flag apron and pickups on each side'),('K123.3','Blue lane between a wedge and the flag platform'))
part(36,416,428,'01   /   Raised home deck','Build a wide team-colored deck, checker strip, four front pillars with purple feet and a lower pointed flag apron. Use flank ramps to reach the deck. Give the back corners rounded collision and leave the pillar gaps driveable.',13.5)
part(488,416,430,'02   /   Low cover and striped cuts','Build two low triangular wings and a narrow central divider. The blue lane spans about 639 px at image row 640 beside a 121 px kart. Start at 5 Wk of clearance, then test the approach in both directions.',13.5)
note(566,'Suggested construction coordinates for the blue side','Start the rear deck at x = 65 and end it at 85. Point the apron toward x = 46. Set the center divider from x = 29 to 41. Use |z| = 7–22 for wing cover and |z| ≈ 29 for the emblem. Adjust the wing edges to maintain the lane gap. Put pickup triggers on their own surfaces.')
page('Arena   /   03','Connect the bridge and the crossing','Use the center for direct passage and raised outside lanes for flanking. Keep a clear route around each striped wall.')
three(('A11.75','Raised outside ramp'),('A13.3','Narrow rail and pickup'),('A18.7','Ramp to orange court'),124)
three(('M47.7','Broad center approach'),('K105.5','Low block and tall baffles'),('M50.8','Exit beside the bridge'),357)
para(36,582,430,'Start the bridge at |z| ≈ 48 Wk, width 7 Wk, with turns near |x| = 56. Add low outer rails, posts and ramp entrances. Check the side opening shown in M 50.8.',13.5)
para(488,582,429,'Use a ±14 Wk crossing with ramps extending toward |x| = 25. Offset block heights. Test the middle gap, the route around each tall wall and the turn onto each bridge.',13.5)
page('Arena   /   04','Match the game mode and HUD','Use the same rules in the calibration session. The earlier match has a different score display and should only inform geometry.')
pair(('K15.7','Private game  •  All weapons and no modifiers'),('K41.7','Own flag must be home to score'))
part(36,413,423,'Capture the Flag','Select Showdown, 20 captures, teams on, bots off and spectating enabled. The lobby shows a 24-player cap. Start with a solo room, then test two players. Preserve the home-flag check in Game.updateFlags.',13.5)
part(488,413,430,'Spawn and spectator views','Use a short readable countdown. Show team score top left, health and goal across the top, and one circular weapon slot at bottom right. Offer a fixed overview, follow view and respawn control. Compare M 2 and M 22.',13.5)
note(568,'Unverified CTF values','The recording never establishes a full flag run. Treat the local 3 s respawn, 20 s flag return, 7 s pickup respawn, 2.5 s spawn shield, carrier speed and pickup restrictions as test parameters. Test score denial, flag return, death and simultaneous steals with two clients.')
page('Weapons   /   01','Read each Space press in context','35 Space presses produced 28 identifiable uses. Five preceded the first visible weapon and two were closely repeated taps.')
table(130,[185,72,155,191,285],['ITEM','USES','INPUT MODEL','FIRST SPACE DOWN','IMPLEMENT FIRST'],[
 ['Nuke','6','Tap','47.484 s','Single projectile and large blast'],
 ['Snowball Blaster','3','Tap','50.783 s','Three aligned ice trails'],
 ['Spiky-Go-Round','1','Activate','52.687 s','Timed orbit and contact checks'],
 ['Mines','2','Tap to sequence','60.864 s','Three rear drops per activation'],
 ['Bullets','3','Tap to sequence','62.845 s','Countdown of nine volleys'],
 ['Lob Sentry','2','Aim and release','67.030 s','Thrown unit that hovers in place'],
 ['Rockets','5','Tap','74.860 s','Parallel salvo of three'],
 ['Lob-Grenuke','3','Charge or cap','97.031 s','Sticky explosive and fuse'],
 ['Cannonballs','2','Aim and release','112.182 s','Staggered ballistic shots'],
 ['Machine Gun','1','Tap to sequence','149.684 s','175-count automatic burst']],35)
part(36,532,420,'What the CSV can establish','Exact key times, hold lengths and their sequence. The companion fire-log.csv pairs each input with its likely item. Slot transitions are estimates from video sampled at 30 Hz. Allow a few frames for display delay.',13.4)
part(488,532,420,'What still needs a target','The private run shows no opposing kart taking hits. Damage, knockback, friendly fire, lock range and rarity remain open. The sample counts describe this run only. Never use them directly as drop weights.',13.4)
def weapons(title,sub,entries,links):
 page('Weapons   /   '+str(n-9).zfill(2),title,sub)
 for i,(name,a,b,seen,build,test) in enumerate(entries):
  y=125+266*i
  frame(a[0],36,y,218,a[1]);frame(b[0],263,y,218,b[1])
  label(502,y-3,name,19,accent,'heavy')
  bottom=para(503,y+30,417,seen,13.5,ink)
  bottom=para(503,bottom+10,417,build,13.4,mid)
  if bottom>y+188: print('wep overflow',name,bottom)
  box(36,y+190,888,47,pale,7)
  label(47,y+204,'TEST',11,cool,'heavy')
  bottom=para(96,y+197,813,test,12.5,ink)
  if bottom>y+235:print('test overflow',name)
 label(36,648,'REFERENCE CHECK',10,muted,'heavy')
 for j,(txt,url) in enumerate(links):link(170+j*244,646,txt,url)
standard=[('CrazyGames weapon descriptions',cg),('NamuWiki • section 3',namu)]
weapons('Separate the two missile patterns','The radiation icon produces one projectile. The red and white missile icon produces three tracks.',[
 ('Nuke',('K71.4','Single launcher'),('K72.0','Smoke trail'),
 'Space goes down at 71.845 s for 106 ms. The icon clears around 71.87 s. A separate shot at 78.985 s detonates near the ramp by 80.2 s.',
 'Spawn one large forward missile. Resolve the first swept impact, apply splash once and clear the held slot independently of projectile life. Tune travel speed and blast radius with fixed targets.',
 'Fire through a gap, then at the ramp and at a wall. Verify a single impact and compare targets at the center and edge of the blast.'),
 ('Rockets',('K74.5','Three loaded'),('K88.2','Three trails'),
 'The 150 ms tap at 87.745 s gives three visible tracks. The 136 ms tap at 124.001 s does the same in the striped cut. The display empties before the rockets finish travelling.',
 'Replace the current three individually fired homing shots in this preset with three forward starts from one activation. Give each projectile its own collision and lifetime. Leave tracking off for the first test.',
 'Aim the outer rocket into cover while the other two pass. Check separate impacts. A solo recording cannot rule out aim assistance against a moving target.')],standard)
weapons('Split burst fire from the mounted gun','The yellow bullet icon and the green rotary gun have different counters and firing schedules.',[
 ('Bullets',('K62.7','9 groups ready'),('K63.5','5 remaining'),
 'Each Space tap lasts only 134–209 ms. The slot clears about 1.67 s after each press. The displayed counter counts down from 9.',
 'Start nine groups about 0.20 s apart. Use three short parallel projectiles per group as a trial based on the secondary description. Sample kart heading each time a group fires. Keep that choice configurable.',
 'Tap once and release while turning. Verify nine groups, one pickup consumed, and no interruption on keyup. Compare fixed aim against heading sampled per group.'),
 ('Machine Gun',('K150.25','155 remaining'),('K152.25','55 remaining'),
 'The gun starts at 175. Space is held from 149.684 to 149.910 s. A decline of 100 counts in 2.00 s gives 50 counts/s. The icon clears near 153.37 s.',
 'Simulate a short startup followed by about 3.5 s of automatic fire. Separate HUD drain from actual damage ticks. Test nearby target selection and occlusion before enabling auto-aim. Local minigun currently needs a held key.',
 'Compare the counter at 30, 60 and 120 render frames/s. Repeat with an enemy beside the kart, behind cover and out of range. Check whether the gun pivots.')],standard)
weapons('Model the ice volley and rotating spikes','Use separate states for firing, traveling projectiles, frozen targets and a timed weapon attached to the driver.',[
 ('Snowball Blaster',('K128.4','Ice volley'),('K147.4','Three trails'),
 'Space at 128.072 s and 146.998 s launches three icy projectiles. The slot clears promptly. The wall impact after the 50.783 s press is a poor reference for enemy freeze duration.',
 'Add a finite travel range, icy trails and a short-lived burst on contact. CrazyGames describes a 3 s freeze during which a ram can eliminate the target. Mark the duration as a test value.',
 'Hit a moving target. Verify input suppression, ram contact, normal thaw and reset on respawn. Check whether teammates can collide with a frozen player.'),
 ('Spiky-Go-Round',('K53.4','Orbit active'),('K57.4','Final second'),
 'The pickup first shows 6. Space at 52.687 s starts a countdown that reaches zero near 58.8 s. Five dark balls rotate around the driver. The effect persists after key release.',
 'Start with a 6 s timer and five orbiting hit volumes, 72° apart. Keep the pickup slot busy while active. Compute contact on the server and interpolate the same phase on each client. Verify speed and defense changes separately.',
 'Drive past a box while active and after expiry. Check the exact hit radius at low and high speeds, then try spikes against another rammer and invincibility.')],standard)
weapons('Give traps different placement rules','A mine sequence follows the kart. The thrown explosive uses an aiming guide and can stick to vertical cover.',[
 ('Mines',('K61.2','Rear drops'),('K75.2','Mines remain'),
 'The 149 ms tap at 60.864 s empties the three-count slot by 61.30 s. The second set at 142.097 s clears near 142.57 s. Three green discs remain on the court.',
 'Place one disc behind the current kart pose at 0, 0.2 and 0.4 s as a first trial. Query ground height each time. Use team-aware colors and keep arming delay, expiry and hit damage separate.',
 'Drive a curve during deployment. The three mines should trace that curve. Check a ramp, a ledge and a friendly crossing. Measure actual arming and lifetime.'),
 ('Lob-Grenuke',('K103.4','Aim dots'),('K105.5','Wall attachment'),
 'The second throw starts at 103.018 s, releases at 103.631 s and sticks to a striped wall. The first icon disappears near 97.83 s, before Space comes up at 98.516 s.',
 'Display a charge arc, sweep the projectile to its first contact and attach using the surface normal. Test automatic launch at a charge limit. Secondary descriptions suggest a proximity trigger plus a backup fuse.',
 'Compare 0.13, 0.61 and 1.49 s holds. Log launch time independently of slot clearing. Check attachment on vertical, sloped and horizontal surfaces.')],standard)
weapons('Share aiming across the lobbed weapons','The dotted preview is a useful shared control. After release each payload needs its own simulation.',[
 ('Cannonballs',('K131.8','Guide visible'),('K132.21','Arcing volley'),
 'The two holds last 0.947 and 1.214 s. In the second, Space comes up at 131.862 s. Several balls are visible by 132.21 s and the slot has just cleared.',
 'Start with four balls per volley per CrazyGames. Spread launches over roughly 0.35 s. Use the same gravity and initial velocity for preview and flight. Add a radius to collision so a shot cannot pass through a thin wall.',
 'Compare taps and long holds on both a flat lane and a ramp. Count every release at high frame rate and compare landing separation, range and wall contact.'),
 ('Lob Sentry',('K120.5','Aim dots'),('K126.8','Hovering gun'),
 'The rotor icon appears twice. The two holds last 0.523 and 0.943 s. A hovering green gun is visible at 126.8 s while a different explosive is already on the ground.',
 'Tall Team names Lob Sentry in the Season 21 release notes. Launch a separate entity, settle it above a valid surface and keep its ownership after the slot clears. Its targeting, lifetime and fire rate need an opponent test.',
 'Throw beside a pillar. Move a second kart into view, behind the pillar and away again. Record first target acquisition, loss of sight, last shot and disappearance.')],[('CrazyGames • Cannonballs',cg),('Tall Team • version history',store)])
page('Implementation   /   01','Change the firing protocol before adding items','The current server treats fire as one instant. A charged throw needs a start, a release and a rule for cancellation.')
table(128,[173,317,398],['FILE','CURRENT BEHAVIOR','CHANGE FOR THE REFERENCE PRESET'],[
['public/js/main.js','tryFire sends one fire message. Only the minigun repeats while held.','Send press and release edges with input sequence and pickup ID. Show aim dots while charging. Cancel on focus loss.'],
['server/game.js','Game.fire spends one ammo per call. updateBoxes uses a five-item pool.','Own the action clock, charges, burst index, cooldowns and placement. Reject duplicate sequences and old pickup IDs.'],
['server/bots.js','Bots pick firing moments by weapon name.','Let bots submit the same edges as humans. Choose aim time from target distance. Plan turns around traps.'],
['public/js/world.js','Rockets, mines, particles and flags each have their own render state.','Pool meshes by ID. Replicate shots, orbit start, trap normal, sentry ownership and expiry. Attach held meshes to the chassis.'],
['public/js/audio.js','Effects are triggered by game events.','Add shot, charge, warning and expiry cues. The WebM is silent. Do not infer an audio mix from it.']],68,sz=13)
part(36,521,426,'One pickup, one action','Use empty → ready → aiming or executing → empty. Detach world effects from the slot. Schedule shots by elapsed simulation time. At 30 Hz a 50-count/s gun needs an accumulator that can drain multiple counts per tick.',13.4)
part(491,521,427,'Prevent stale releases','The second Space press at 103.646 s follows release by 15 ms. Discard it if the first item is already spent. On death, reset, disconnect or round end, explicitly cancel charges and any pending owner-bound effects.',13.4)
page('Implementation   /   02','Make one route playable before mirroring','Build this as a selectable preset. Preserve Stormspire Isles as the regression map while measurements change.')
table(126,[167,401,320],['STAGE','WORK','EXIT CHECK'],[
['1    Camera','Use the optional camera mode. Add a spring arm from the driver to the desired camera. Sweep against walls and return slowly after clearing them.','The near and moving targets pass. Approaching a wall does not hide the driver or show through the map.'],
['2    Graybox','In shared/map.js define floor polygons, ramp planes, beveled walls, pickup heights and rails. Use an arena ID in the server welcome and load matching geometry before play.','Drive from a base through the cut, up the middle and onto an outer lane. No invisible wall, step or seam interrupts travel.'],
['3    Physics','Use the same collision boundaries for groundAt, blocked, solidAt and the visual mesh. Preserve local 60 Hz substeps. Measure brake, coast, reverse, grip and turning separately.','Human and bot replay the same inputs within a chosen tolerance. Test a glancing pillar hit, a bridge rail and a landing.'],
['4    Combat','Keep weapon IDs and behavior families in a shared registry. Add straight shots, sequences, lobbers and contact effects in that order. Change bot use, HUD and snapshots with each family.','One tap consumes one pickup. Delayed clients see the same shot count, item state, guide endpoint and expiry.'],
['5    Match','Add support for 20-point CTF, isolated practice, team switching and spectator cameras. Rebuild waypoints and minimap from the same geometry.','Run the two-player flag tests, then npm run simtest. Check collisions and scores as well as process completion.']],85,sz=13.2)
note(585,'Make the server authoritative for the tuned mode','Game.onMessage currently accepts client coordinates. Send sequenced input instead, simulate on the server and reconcile predicted positions. This lets the server place weapons at the actual kart pose.')
page('Validation   /   01','Capture the missing measurements','The largest remaining uncertainty is real acceleration. Use the same camera and a stationary observer for repeatable trials.')
three(('M22','Follow view at blue'),('M2','Fixed spectator view'),('K107.4','Camera close to cover'))
table(354,[175,388,325],['TEST','RECORD','MEASURE'],[
['Standing launch','Settle at an identifiable seam. Press W for 3 s with no steering or weapons. Repeat three times.','Crossing times in Wk/s. Fit time to 90% speed. Compare with local velocity.'],
['Steer and slide','Enter the emblem at speed. Hold D for 1 s, repeat with A, then repeat with W taps.','Turn radius, yaw per second and slide recovery. No Shift input appears in this log.'],
['Weapons','Use a private two-player room. Restrict the pool if available. Test one direct hit, a near miss and cover.','HP difference, splash falloff, stun, arming time and effect duration. Record both views.'],
['Missing items','Look for Invincibility and Fake Lootbox separately. Neither icon is confirmed in this run.','Treat contact immunity and a decoy trap as secondary descriptions until observed.']],65,sz=13.1)
link(36,651,'Selector • Smash Karts Wiki, Season 18',season);link(377,651,'Invincibility • CrazyGames',cg);link(660,651,'Decoy • NamuWiki §3.5',namu)
page('Validation   /   02','Evidence and reproducibility','Every screenshot is a frame from your recordings. The input log belongs to K alone. The other clocks are independent.')
table(123,[117,437,334],['SOURCE','FILE','USE'],[
['K   /   155.75 s','kart-scope-1797885214817.webm + .csv','1920 × 1080. Key timing, HUD, screen scale and crossing details.'],
['M   /   59.85 s','Screen Recording 2026-12-22 at 2.08.18 AM.mov','3056 × 1898. Spectator overview, blue approach and side exit.'],
['A   /   65.61 s','Screen Recording 2026-12-22 at 1.49.21 AM.mov','1528 × 950. Bridge traversal, ramps and cover from the earlier match.']],49,sz=13)
part(36,320,425,'Frame measurements','For near and moving views, take the outer dark pixels inside the rear-kart crop x = 810–1109, y = 510–779. Use a maximum RGB channel below 123 as a repeatable proxy. Exclude shadows, occlusion and weapons. Allow several pixels of edge uncertainty.',13.2)
part(491,320,425,'Camera reconstruction','Fit successive lane stripes at x = 880 to a projective sequence. Intersect both road edges at that horizon and extrapolate stripe lines sideways. For centered orthogonal vanishing points, focal length squared is the negative dot product. See check-scale.mjs for the samples.',13.2)
label(36,475,'Source checks',17,ink,'bold')
para(36,505,868,'Individual searches in the Smash Karts Wiki did not yield a complete weapon catalog. Use the linked community descriptions as hypotheses. Tall Team’s version history verifies the Lob Sentry name. The measurements above come from the recordings.',13.5)
for i,(t,url) in enumerate([('Smash Karts Wiki • home',wiki),('Smash Karts Wiki • custom weapon selector',season),('Tall Team • version history',store),('CrazyGames • weapon descriptions',cg),('NamuWiki • weapons, section 3',namu)]):
 link(36+(i%2)*455,572+27*(i//2),t,url)
pdf.save()
print(n,'pages',len(used),'frames')

