require("dotenv").config();
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: "/ws" });
const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
const ADMIN_SETUP_KEY = process.env.ADMIN_SETUP_KEY || "";
const DB_FILE = path.join(process.env.VICECORD_DATA_DIR || __dirname, "data.json");

const freshDB = () => ({ users: [], sessions: [], friends: [], groups: [], messages: [], bans: [] });
let db = freshDB();
try { if (fs.existsSync(DB_FILE)) db = { ...freshDB(), ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) }; }
catch (e) { console.error("Could not read data.json:", e.message); process.exit(1); }
function save() {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
const now = () => Date.now();
const id = () => crypto.randomBytes(12).toString("hex");
const hash = s => crypto.createHash("sha256").update(s).digest("hex");
const norm = s => String(s || "").trim().toLowerCase();
const publicUser = u => ({ username:u.username, bio:u.bio || "", avatarColor:u.avatarColor || "#84cc16", banner:u.banner || "linear-gradient(120deg,#14532d,#ca8a04)", createdAt:u.createdAt });
const cookie = (name, value, maxAge) => `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map(x => x.trim()).filter(Boolean).map(x => {
    const i=x.indexOf("="); return [x.slice(0,i), decodeURIComponent(x.slice(i+1))];
  }));
}
function sessionUser(req) {
  const token = parseCookies(req).vc_session;
  if (!token) return null;
  const s = db.sessions.find(x => x.tokenHash === hash(token) && x.expiresAt > now());
  if (!s) return null;
  return db.users.find(u => u.id === s.userId && !u.banned) || null;
}
function requireAuth(req,res,next) {
  const u=sessionUser(req); if(!u) return res.status(401).json({error:"Please log in again."});
  req.user=u; next();
}
function cleanText(s,max=2000) { return String(s || "").trim().slice(0,max); }
function send(ws,obj) { if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function userSockets(userId) { return [...wss.clients].filter(c=>c.readyState===WebSocket.OPEN && c.userId===userId); }
function emitUser(userId,obj) { userSockets(userId).forEach(ws=>send(ws,obj)); }
function friendsOf(userId) { return db.friends.filter(f=>f.status==="accepted" && (f.a===userId||f.b===userId)).map(f=>f.a===userId?f.b:f.a); }
function groupMembers(groupId) { return db.groups.find(g=>g.id===groupId)?.members || []; }
function canReadChannel(user, channel) {
  if (channel.startsWith("dm:")) {
    const other=channel.slice(3);
    return db.friends.some(f=>f.status==="accepted" && ((f.a===user.id&&f.b===other)||(f.b===user.id&&f.a===other)));
  }
  if (channel.startsWith("group:")) return groupMembers(channel.slice(6)).includes(user.id);
  return ["general","cruise","neon"].includes(channel);
}
function channelRecipients(channel) {
  if(channel.startsWith("dm:")) return [channel.slice(3)];
  if(channel.startsWith("group:")) return groupMembers(channel.slice(6));
  return db.users.filter(u=>!u.banned).map(u=>u.id);
}
function broadcastChannel(channel,obj,except=null) {
  const recipients=channelRecipients(channel);
  for(const uid of recipients) if(uid!==except) emitUser(uid,obj);
}
function profileUpdate(user, patch) {
  user.bio=cleanText(patch.bio,160);
  user.avatarColor=/^#[0-9a-f]{6}$/i.test(patch.avatarColor||"")?patch.avatarColor:"#84cc16";
  const banner=String(patch.banner||"");
  user.banner=/^linear-gradient\([a-zA-Z0-9%,.\s#-]{1,180}\)$/.test(banner)?banner:"linear-gradient(120deg,#14532d,#ca8a04)";
}

app.use(express.json({limit:"32kb"}));
app.use(express.static(path.join(__dirname,"public")));
app.get("/api/me",(req,res)=>{
  const u=sessionUser(req); if(!u) return res.json({user:null});
  res.json({user:{...publicUser(u),isAdmin:!!u.isAdmin}});
});
app.post("/api/register",(req,res)=>{
  const username=cleanText(req.body.username,24);
  const password=String(req.body.password||"");
  const adminKey=String(req.body.adminKey||"");
  if(!/^[A-Za-z0-9_]{3,24}$/.test(username)) return res.status(400).json({error:"Username must be 3â€“24 letters, numbers or underscores."});
  if(password.length<1 || password.length>128) return res.status(400).json({error:"Password must be 10â€“128 characters."});
  if(db.users.some(u=>norm(u.username)===norm(username))) return res.status(409).json({error:"That username is already taken."});
  const wantsAdmin=norm(username)==="cypherj7391";
  if(wantsAdmin && (!ADMIN_SETUP_KEY || !crypto.timingSafeEqual(Buffer.from(hash(adminKey)),Buffer.from(hash(ADMIN_SETUP_KEY))))) {
    return res.status(403).json({error:"The Cypherj7391 admin account needs the server's ADMIN_SETUP_KEY."});
  }
  const salt=crypto.randomBytes(16).toString("hex");
  const passwordHash=crypto.scryptSync(password,salt,64).toString("hex");
  const u={id:id(),username,salt,passwordHash,bio:"",avatarColor:"#84cc16",banner:"linear-gradient(120deg,#14532d,#ca8a04)",createdAt:now(),isAdmin:wantsAdmin,banned:false};
  db.users.push(u); save(); createSession(u,res);
});
function createSession(u,res) {
  const token=crypto.randomBytes(32).toString("hex");
  db.sessions=db.sessions.filter(s=>s.expiresAt>now());
  db.sessions.push({tokenHash:hash(token),userId:u.id,expiresAt:now()+30*24*60*60*1000});
  save(); res.setHeader("Set-Cookie",cookie("vc_session",token,30*24*60*60));
  res.json({user:{...publicUser(u),isAdmin:!!u.isAdmin}});
}
app.post("/api/login",(req,res)=>{
  const username=norm(req.body.username), password=String(req.body.password||"");
  const u=db.users.find(x=>norm(x.username)===username);
  if(!u||u.banned) return res.status(401).json({error:"Invalid username or password."});
  const candidate=crypto.scryptSync(password,u.salt,64);
  const actual=Buffer.from(u.passwordHash,"hex");
  if(candidate.length!==actual.length||!crypto.timingSafeEqual(candidate,actual)) return res.status(401).json({error:"Invalid username or password."});
  createSession(u,res);
});
app.post("/api/logout",requireAuth,(req,res)=>{
  const token=parseCookies(req).vc_session;
  db.sessions=db.sessions.filter(s=>s.tokenHash!==hash(token)); save();
  res.setHeader("Set-Cookie",cookie("vc_session","",0)); res.json({ok:true});
});
app.patch("/api/profile",requireAuth,(req,res)=>{
  profileUpdate(req.user,req.body); save(); res.json({user:publicUser(req.user)});
});
app.get("/api/bootstrap",requireAuth,(req,res)=>{
  const ids=friendsOf(req.user.id);
  const friends=ids.map(uid=>{const u=db.users.find(x=>x.id===uid);return u?{...publicUser(u),id:u.id}:null;}).filter(Boolean);
  const requests=db.friends.filter(f=>f.status==="pending"&&f.b===req.user.id).map(f=>{const u=db.users.find(x=>x.id===f.a);return u?{...publicUser(u),id:u.id}:null;}).filter(Boolean);
  const groups=db.groups.filter(g=>g.members.includes(req.user.id)).map(g=>({id:g.id,name:g.name,members:g.members.map(uid=>db.users.find(u=>u.id===uid)).filter(Boolean).map(publicUser)}));
  res.json({friends,requests,groups,channels:["general","cruise","neon"]});
});
app.get("/api/messages/:channel",requireAuth,(req,res)=>{
  const ch=cleanText(req.params.channel,100);
  if(!canReadChannel(req.user,ch)) return res.status(403).json({error:"You don't have access to this conversation."});
  res.json({messages:db.messages.filter(m=>m.channel===ch).slice(-300)});
});
app.post("/api/messages",requireAuth,(req,res)=>{
  const channel=cleanText(req.body.channel,100), text=cleanText(req.body.text,2000);
  if(!text) return res.status(400).json({error:"Message cannot be empty."});
  if(!canReadChannel(req.user,channel)) return res.status(403).json({error:"You don't have access to this conversation."});
  if(channel.startsWith("dm:") && channel.slice(3)===req.user.id) return res.status(400).json({error:"Invalid conversation."});
  const m={id:id(),channel,userId:req.user.id,username:req.user.username,text,createdAt:now()};
  db.messages.push(m); if(db.messages.length>30000) db.messages=db.messages.slice(-25000); save();
  broadcastChannel(channel,{type:"message",message:m},req.user.id);
  res.json({message:m});
});
app.post("/api/friends/request",requireAuth,(req,res)=>{
  const username=norm(req.body.username);
  const target=db.users.find(u=>norm(u.username)===username&&!u.banned);
  if(!target||target.id===req.user.id) return res.status(404).json({error:"User not found."});
  let f=db.friends.find(x=>(x.a===req.user.id&&x.b===target.id)||(x.b===req.user.id&&x.a===target.id));
  if(f?.status==="accepted") return res.status(409).json({error:"Already friends."});
  if(f?.status==="pending"&&f.b===req.user.id){f.status="accepted";save();emitUser(target.id,{type:"friendAccepted",user:publicUser(req.user)});return res.json({ok:true,accepted:true});}
  if(f) return res.status(409).json({error:"Friend request already sent."});
  db.friends.push({a:req.user.id,b:target.id,status:"pending",createdAt:now()});save();
  emitUser(target.id,{type:"friendRequest",user:publicUser(req.user)});res.json({ok:true});
});
app.post("/api/friends/accept",requireAuth,(req,res)=>{
  const from=String(req.body.userId||"");
  const f=db.friends.find(x=>x.a===from&&x.b===req.user.id&&x.status==="pending");
  if(!f) return res.status(404).json({error:"Request not found."});
  f.status="accepted";save();const u=db.users.find(x=>x.id===from);
  emitUser(from,{type:"friendAccepted",user:publicUser(req.user)});res.json({ok:true,user:publicUser(u)});
});
app.post("/api/groups",requireAuth,(req,res)=>{
  const name=cleanText(req.body.name,40);
  const usernames=Array.isArray(req.body.members)?req.body.members.slice(0,30):[];
  if(name.length<2) return res.status(400).json({error:"Group name must be at least 2 characters."});
  const ids=[req.user.id,...usernames.map(n=>db.users.find(u=>norm(u.username)===norm(n))?.id).filter(Boolean)];
  const unique=[...new Set(ids)];
  const g={id:id(),name,members:unique,createdBy:req.user.id,createdAt:now()};
  db.groups.push(g);save();
  unique.forEach(uid=>emitUser(uid,{type:"groupCreated",group:{id:g.id,name:g.name}}));
  res.json({group:{id:g.id,name:g.name}});
});
app.post("/api/groups/:id/add",requireAuth,(req,res)=>{
  const g=db.groups.find(x=>x.id===req.params.id);
  if(!g||!g.members.includes(req.user.id)) return res.status(404).json({error:"Group not found."});
  const target=db.users.find(u=>norm(u.username)===norm(req.body.username));
  if(!target) return res.status(404).json({error:"User not found."});
  if(!g.members.includes(target.id)){g.members.push(target.id);save();emitUser(target.id,{type:"groupCreated",group:{id:g.id,name:g.name}});}
  res.json({ok:true});
});
app.get("/api/admin",requireAuth,(req,res)=>{
  if(!req.user.isAdmin||norm(req.user.username)!=="cypherj7391") return res.status(403).json({error:"Admin access denied."});
  res.json({users:db.users.map(u=>({...publicUser(u),isAdmin:!!u.isAdmin,banned:!!u.banned})),groups:db.groups.map(g=>({id:g.id,name:g.name,members:g.members.length})),messageCount:db.messages.length});
});
app.post("/api/admin/ban",requireAuth,(req,res)=>{
  if(!req.user.isAdmin||norm(req.user.username)!=="cypherj7391") return res.status(403).json({error:"Admin access denied."});
  const target=db.users.find(u=>u.id===req.body.userId);
  if(!target) return res.status(404).json({error:"User not found."});
  if(target.isAdmin) return res.status(400).json({error:"The admin account cannot be banned here."});
  target.banned=!!req.body.banned;
  if(target.banned){db.sessions=db.sessions.filter(s=>s.userId!==target.id);userSockets(target.id).forEach(ws=>ws.close(4001,"Account banned"));}
  save();res.json({ok:true});
});
app.delete("/api/admin/messages/:id",requireAuth,(req,res)=>{
  if(!req.user.isAdmin||norm(req.user.username)!=="cypherj7391") return res.status(403).json({error:"Admin access denied."});
  db.messages=db.messages.filter(m=>m.id!==req.params.id);save();res.json({ok:true});
});

const voiceRooms=new Map();
function roomUsers(room){return [...wss.clients].filter(c=>c.readyState===WebSocket.OPEN&&c.voiceRoom===room);}
wss.on("connection",(ws,req)=>{
  const fakeReq={headers:req.headers};const u=sessionUser(fakeReq);
  if(!u){ws.close(4001,"Not authenticated");return;}
  ws.userId=u.id;ws.username=u.username;
  send(ws,{type:"ready",user:publicUser(u)});
  const online=()=>db.users.filter(x=>userSockets(x.id).length>0).map(publicUser);
  friendsOf(u.id).forEach(uid=>emitUser(uid,{type:"presence",users:online()}));
  ws.on("message",raw=>{
    let d;try{d=JSON.parse(raw.toString())}catch{return;}
    if(d.type==="voiceJoin"){
      const room=cleanText(d.room,100);
      if(!room||!((room.startsWith("voice:")&&canReadChannel(u,room.slice(6)))||(room.startsWith("groupvoice:")&&groupMembers(room.slice(11)).includes(u.id)))) return;
      if(ws.voiceRoom){roomUsers(ws.voiceRoom).forEach(peer=>send(peer,{type:"voiceLeft",userId:u.id}));}
      ws.voiceRoom=room;
      roomUsers(room).filter(peer=>peer!==ws).forEach(peer=>send(peer,{type:"voicePeer",userId:u.id,username:u.username}));
      send(ws,{type:"voiceJoined",room,peers:roomUsers(room).filter(peer=>peer!==ws).map(p=>({userId:p.userId,username:p.username}))});
    }
    if(d.type==="voiceLeave"&&ws.voiceRoom){roomUsers(ws.voiceRoom).filter(p=>p!==ws).forEach(p=>send(p,{type:"voiceLeft",userId:u.id}));ws.voiceRoom=null;}
    if(d.type==="signal"&&ws.voiceRoom){
      const peer=userSockets(String(d.to||"")).find(p=>p.voiceRoom===ws.voiceRoom);
      if(peer)send(peer,{type:"signal",from:u.id,data:d.data});
    }
  });
  ws.on("close",()=>{
    if(ws.voiceRoom)roomUsers(ws.voiceRoom).filter(p=>p!==ws).forEach(p=>send(p,{type:"voiceLeft",userId:u.id}));
    const onlineNow=online();
    friendsOf(u.id).forEach(uid=>emitUser(uid,{type:"presence",users:onlineNow}));
  });
});
server.listen(PORT,()=>console.log(`Vicecord running at http://localhost:${PORT}`));


