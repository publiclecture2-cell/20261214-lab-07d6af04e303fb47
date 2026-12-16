const TTL = 8 * 60 * 60;
const ID = /^[a-f0-9-]{36}$/;
const ASSET = /^[a-f0-9]{64}$/;
const colors = /^#[a-f0-9]{6}$/i;
const builtIn = new Set(["cover.png", "launch.png", "chat.png", "check.png"]);
const encoder = new TextEncoder();
const json = (body, status = 200) => Response.json(body, {
  status, headers: {"Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"}
});
const error = (message, status) => json({error:message}, status);

function same(a, b) {
  let diff = a.length ^ b.length;
  for(let i=0;i<Math.max(a.length,b.length);i++)diff |= (a.charCodeAt(i)||0) ^ (b.charCodeAt(i)||0);
  return diff === 0;
}

async function sign(secret, value) {
  const key = await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(await crypto.subtle.sign("HMAC",key,encoder.encode(value)));
}
function hex(buffer) { return Array.from(new Uint8Array(buffer),n=>n.toString(16).padStart(2,"0")).join(""); }
async function authenticated(request, secret) {
  const cookie=request.headers.get("Cookie")?.match(/(?:^|;\s*)dn_admin=([\d]+\.[a-f0-9]{64})(?:;|$)/)?.[1];
  if(!cookie || !secret)return false;
  const [expiration,signature]=cookie.split(".");
  return Number(expiration)>Date.now()/1000 && same(signature,await sign(secret,"dn-admin."+expiration));
}
function session(value, age) {
  return `dn_admin=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;
}
function redirect(cookie) {
  const headers=new Headers({Location:"/admin","Cache-Control":"no-store"});
  if(cookie)headers.set("Set-Cookie",cookie);
  return new Response(null,{status:303,headers});
}
async function staticFile(env, url, asset) {
  const response=await env.ASSETS.fetch(new URL(asset,url));
  const headers=new Headers(response.headers);
  headers.set("Cache-Control","no-store");
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("Content-Security-Policy","default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
  return new Response(response.body,{status:response.status,headers});
}
function bounded(value,low,high){return Number.isInteger(value)&&value>=low&&value<=high;}
function isText(value,max){return typeof value==="string"&&value.length<=max;}
function validProject(data){
  if(!data||!isText(data.title,220)||!isText(data.url,800)||!bounded(data.version,0,1e9)||
    !(data.id===""||ID.test(data.id))||!Array.isArray(data.cards)||data.cards.length!==4)return false;
  if(data.url){
    try{const url=new URL(data.url);if(!["https:","http:"].includes(url.protocol)||url.username||url.password)return false;}
    catch{return false;}
  }
  return data.cards.every(card=>card&&colors.test(card.background)&&(card.art===""||builtIn.has(card.art))&&
    (card.export===undefined||ASSET.test(card.export))&&Array.isArray(card.layers)&&card.layers.length<=16&&card.layers.every(item=>
      item&&isText(item.name,40)&&bounded(item.x,0,1032)&&bounded(item.y,0,1305)&&bounded(item.width,48,1080-item.x)&&
      bounded(item.height,45,1350-item.y)&&(item.type==="image"?ASSET.test(item.asset):
      item.type==="text"&&isText(item.text,2000)&&bounded(item.size,18,200)&&colors.test(item.color)&&
      [400,500,700,900].includes(item.weight)&&["left","center","right"].includes(item.align)&&["sans","serif"].includes(item.family))));
}
function imageType(bytes){
  if(bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71&&bytes[4]===13&&bytes[5]===10&&bytes[6]===26&&bytes[7]===10)return "image/png";
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return "image/jpeg";
  const magic=new TextDecoder().decode(bytes.slice(0,12));
  if(magic.startsWith("RIFF")&&magic.endsWith("WEBP"))return "image/webp";
  return "";
}
async function api(request, env, path){
  const method=request.method;
  if(path==="/api/admin/media"&&method==="POST"){
    if(Number(request.headers.get("Content-Length"))>8_000_000)return error("이미지는 8MB까지 올릴 수 있습니다.",413);
    const content=await request.arrayBuffer();
    if(content.byteLength>8_000_000)return error("이미지는 8MB까지 올릴 수 있습니다.",413);
    const type=imageType(new Uint8Array(content));
    if(!type||request.headers.get("Content-Type")!==type)return error("PNG, JPEG, WebP 이미지만 올릴 수 있습니다.",400);
    const id=hex(await crypto.subtle.digest("SHA-256",content));
    await env.MEDIA.put(id,content,{httpMetadata:{contentType:type}});
    return json({id},201);
  }
  if(path.startsWith("/api/admin/media/")&&method==="GET"){
    const id=path.split("/").pop();
    if(!ASSET.test(id))return error("이미지를 찾을 수 없습니다.",404);
    const image=await env.MEDIA.get(id);
    if(!image)return error("이미지를 찾을 수 없습니다.",404);
    return new Response(image.body,{headers:{"Content-Type":image.httpMetadata.contentType,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
  }
  if(path==="/api/admin/projects"){
    if(method==="GET"){
      const {results}=await env.DB.prepare("SELECT id,title FROM projects ORDER BY updated DESC").all();
      return json(results);
    }
    if(method==="POST"){
      const text=await request.text();
      if(text.length>180_000)return error("저장할 내용이 너무 큽니다.",413);
      const project=JSON.parse(text);
      if(!validProject(project))return error("카드 편집값을 확인해 주세요.",400);
      const now=Date.now();
      const id=project.id||crypto.randomUUID();
      const version=project.version+1;
      if(!project.id){
        await env.DB.prepare("INSERT INTO projects (id,title,data,version,updated) VALUES (?,?,?,?,?)")
          .bind(id,project.title,text,version,now).run();
      }else{
        const result=await env.DB.prepare("UPDATE projects SET title=?,data=?,version=?,updated=? WHERE id=? AND version=?")
          .bind(project.title,text,version,now,id,project.version).run();
        if(!result.meta.changes)return error("다른 창에서 작업이 변경됐습니다. 다시 불러오세요.",409);
      }
      return json({id,version});
    }
  }
  if(path.startsWith("/api/admin/projects/")){
    const id=path.split("/").pop();
    if(!ID.test(id))return error("작업을 찾을 수 없습니다.",404);
    if(method==="GET"){
      const row=await env.DB.prepare("SELECT data,version FROM projects WHERE id=?").bind(id).first();
      return row?json({...JSON.parse(row.data),id,version:row.version}):error("작업을 찾을 수 없습니다.",404);
    }
    if(method==="DELETE"){
      const body=await request.json();
      if(!bounded(body.version,1,1e9))return error("작업 버전을 확인해 주세요.",400);
      const result=await env.DB.prepare("DELETE FROM projects WHERE id=? AND version=?").bind(id,body.version).run();
      return result.meta.changes?json({deleted:true}):error("작업을 찾을 수 없거나 다른 창에서 변경됐습니다.",409);
    }
  }
  return error("페이지를 찾을 수 없습니다.",404);
}

export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    const path=url.pathname;
    const method=request.method;
    const apiRoute=path.startsWith("/api/admin/");
    if(!apiRoute&&!path.startsWith("/editor-assets/")&&path!=="/admin"&&!path.startsWith("/admin/")) return env.ASSETS.fetch(request);
    if(method!=="GET"&&(request.headers.get("Origin")!==url.origin||request.headers.get("Sec-Fetch-Site")==="cross-site")){
      return error("이 주소에서 보낸 요청만 처리합니다.",403);
    }
    try{
      if(path==="/admin/login"&&method==="POST"){
        if(!env.ADMIN_PASSWORD||Number(request.headers.get("Content-Length"))>2048)return error("로그인 설정을 확인해 주세요.",503);
        const form=await request.formData();
        if(!same(String(form.get("password")||""),env.ADMIN_PASSWORD))return error("비밀번호가 맞지 않습니다.",401);
        const expiration=Math.floor(Date.now()/1000)+TTL;
        const signature=await sign(env.ADMIN_PASSWORD,"dn-admin."+expiration);
        return redirect(session(`${expiration}.${signature}`,TTL));
      }
      if(path==="/admin/logout"&&method==="POST")return redirect(session("",0));
      const loggedIn=await authenticated(request,env.ADMIN_PASSWORD);
      if((path==="/admin"||path==="/admin/")&&method==="GET")return staticFile(env,url,loggedIn?"/editor-assets/index.html":"/editor-assets/login.html");
      if(path==="/editor-assets/style.css"&&method==="GET")return staticFile(env,url,path);
      if(!loggedIn)return error("관리자 로그인이 필요합니다.",401);
      if(apiRoute)return await api(request,env,path);
      if(method==="GET"&&["/editor-assets/editor.js","/editor-assets/defaults.json"].includes(path))return staticFile(env,url,path);
      const original=path.replace(/^\/editor-assets\//,"");
      if(method==="GET"&&builtIn.has(original)){
        const image=await env.MEDIA.get("editor-original/"+original);
        if(image)return new Response(image.body,{headers:{"Content-Type":"image/png","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
      }
      return error("페이지를 찾을 수 없습니다.",404);
    }catch(cause){
      if(cause instanceof SyntaxError||cause instanceof TypeError)return error("요청 형식을 확인해 주세요.",400);
      console.error(cause);
      return error("저장소 요청을 처리하지 못했습니다.",500);
    }
  }
};
