"use strict";

const W = 1080, H = 1350;
const get = id => document.getElementById(id);
const card = get("card");
const fonts = {sans:'"Noto Sans CJK KR", sans-serif', serif:'"Noto Serif CJK KR", serif'};
const fields = ["family", "size", "color", "weight", "align"];
const artwork = ["cover.png", "launch.png", "chat.png", "check.png"];
const history = [];
let project, original, active = 0, selected = -1, scale = 1, dirty = false;

function note(message) { get("status").textContent = message; }
function frame() { return project.cards[active]; }
function layer() { return frame().layers[selected]; }
function snapshot() {
  history.push({project: structuredClone(project), active, selected});
  if (history.length > 60) history.shift();
  dirty = true;
  if(project.cards[active]){
    delete project.cards[active].export;
    get("saved-png").hidden = true;
  }
}
function metadata() {
  get("article-title").value = project.title;
  get("article-url").value = project.url;
  const link = get("source-link");
  link.hidden = !/^https?:\/\//i.test(project.url);
  link.href = link.hidden ? "#" : project.url;
}
function select(index) {
  selected = index;
  const item = layer();
  [...card.querySelectorAll(".box")].forEach((node, i) => node.classList.toggle("active", i === index));
  get("box-list").value = String(index);
  get("remove-layer").disabled = !item;
  for (const field of fields) {
    get(field).disabled = item?.type !== "text";
    if (item?.type === "text") get(field).value = item[field];
  }
}
function position(node, item) {
  Object.assign(node.style, {left:item.x+"px", top:item.y+"px", width:item.width+"px", height:item.height+"px"});
  if (item.type === "text") Object.assign(node.firstChild.style, {
    fontSize:item.size+"px", fontWeight:item.weight, color:item.color, textAlign:item.align, fontFamily:fonts[item.family]
  });
}
function fitText(node, item) {
  const copy = node.firstChild;
  const previous = item.size;
  // Edited paragraphs and sizing changes stay within the visible card.
  while (copy.scrollHeight > item.height - 6 && item.size > 18) {
    item.size -= 1;
    copy.style.fontSize = item.size + "px";
  }
  return copy.scrollHeight <= item.height - 6 || (item.size = previous, false);
}
function dragHandle(kind, node, item, i) {
  const button = document.createElement("button");
  button.className = kind;
  button.type = "button";
  button.textContent = kind === "move" ? "↔" : "●";
  button.setAttribute("aria-label", kind === "move" ? "선택 항목 이동" : "선택 항목 크기 조절");
  button.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    select(i);
    snapshot();
    const start = {...item};
    button.setPointerCapture(event.pointerId);
    button.onpointermove = pointer => {
      const dx = (pointer.clientX - event.clientX) / scale;
      const dy = (pointer.clientY - event.clientY) / scale;
      if (kind === "move") {
        item.x = Math.round(Math.max(0, Math.min(W - item.width, start.x + dx)));
        item.y = Math.round(Math.max(0, Math.min(H - item.height, start.y + dy)));
      } else if (item.type === "image") {
        const ratio = start.height / start.width;
        item.width = Math.round(Math.max(48, Math.min(W-item.x, (H-item.y)/ratio, start.width+dx)));
        item.height = Math.min(H-item.y, Math.round(item.width*ratio));
      } else {
        item.width = Math.round(Math.max(100, Math.min(W-item.x, start.width+dx)));
        item.height = Math.round(Math.max(45, Math.min(H-item.y, start.height+dy)));
      }
      position(node, item);
      if (item.type === "text") {
        if (!fitText(node, item)) {
          Object.assign(item, start);
          position(node, item);
        }
        get("size").value = item.size;
      }
    };
    button.onlostpointercapture = () => { button.onpointermove = null; };
  };
  return button;
}
function imageUrl(asset) {
  return artwork.includes(asset) ? "/editor-assets/" + asset : "/api/admin/media/" + asset;
}
function render() {
  card.replaceChildren();
  const current = frame();
  card.style.backgroundColor = current.background;
  card.style.backgroundImage = current.art ? `url("${imageUrl(current.art)}")` : "none";
  const list = get("box-list");
  list.replaceChildren(new Option("선택 없음", "-1"));
  if (current.art) {
    const shade = document.createElement("div");
    shade.className = "art-shade";
    card.append(shade);
  }
  current.layers.forEach((item, i) => {
    list.add(new Option(item.name, i));
    const node = document.createElement("div");
    node.className = "box";
    let content;
    if (item.type === "text") {
      content = document.createElement("div");
      content.className = "copy";
      content.contentEditable = "plaintext-only";
      content.setAttribute("role", "textbox");
      content.setAttribute("aria-label", item.name);
      content.textContent = item.text;
      content.onfocus = () => select(i);
      let recorded = false;
      content.onbeforeinput = () => { if (!recorded) snapshot(); recorded = true; };
      content.onblur = () => { recorded = false; };
      content.oninput = () => {
        const old = {...item};
        item.text = content.innerText;
        if (item.text.length > 2000 || !fitText(node, item)) {
          Object.assign(item, old);
          content.textContent = old.text;
          position(node, item);
          note("글자 상자 안에 들어가는 분량까지 편집할 수 있습니다.");
        }
        get("size").value = item.size;
      };
    } else {
      content = document.createElement("img");
      content.className = "layer-image";
      content.src = imageUrl(item.asset);
      content.alt = "";
    }
    node.onclick = () => select(i);
    node.append(content, dragHandle("move", node, item, i), dragHandle("resize", node, item, i));
    position(node, item);
    card.append(node);
  });
  const saved = get("saved-png");
  saved.hidden = !current.export;
  saved.href = current.export ? imageUrl(current.export) : "#";
  saved.download = `동네일보-카드-${active+1}.png`;
  get("background").value = current.background;
  get("number").textContent = `${active + 1} / 4`;
  get("prev").disabled = get("earlier").disabled = active === 0;
  get("next").disabled = get("later").disabled = active === 3;
  select(selected);
}
function openProject(value) {
  project = value;
  active = 0;
  selected = -1;
  dirty = false;
  history.length = 0;
  metadata();
  render();
}
async function api(path, options) {
  const response = await fetch("/api/admin/" + path, {cache:"no-store", ...options});
  const value = await response.json();
  if (!response.ok) throw Error(value.error || "요청을 처리하지 못했습니다.");
  return value;
}
const jsonRequest = (method, value) => ({method, headers:{"Content-Type":"application/json"}, body:JSON.stringify(value)});
async function refreshList() {
  const rows = await api("projects");
  get("project").replaceChildren(new Option("저장된 작업 선택", ""), ...rows.map(row => new Option(row.title || "제목 없는 작업", row.id)));
  get("project").value = project?.id || "";
}
function confirmDiscard() {
  return !dirty || confirm("저장하지 않은 편집을 두고 이동할까요?");
}
function fresh() {
  return {id:"", version:0, title:"", url:"", cards:Array.from({length:4}, () => ({background:"#fbf6ef", art:"", layers:[]}))};
}
function cloneOriginal() {
  return {...fresh(), title:"‘모두의 AI’ 15일 출시…SKT·카카오, 대화형 KTX 예매 예고",
    url:"https://heyjin.gltr-ous.us/articles/4338913862b6.html",
    cards:original.map((boxes, i) => ({
      background:"#10352b", art:artwork[i], layers:boxes.map(box => ({
        ...box, type:"text", family:"sans", y:Math.round(box.y*H/1920),
        height:Math.min(H-Math.round(box.y*H/1920), box.name==="제목" ? 240 : box.name==="본문" ? 185 : 90),
        size:Math.round(box.size*.80)
      }))
    }))
  };
}
function addImage(asset, width, height) {
  const item = layer();
  if (item?.type === "image") {
    item.asset = asset;
    return;
  }
  if(frame().layers.length>=16)throw Error("카드 한 장에는 항목을 최대 16개 넣을 수 있습니다.");
  const ratio = Math.min(880/width, 900/height, 1);
  const w = Math.max(48, Math.round(width*ratio));
  const h = Math.max(48, Math.round(height*ratio));
  frame().layers.push({type:"image",name:"이미지",asset,x:Math.round((W-w)/2),y:Math.round((H-h)/2),width:w,height:h});
  selected = frame().layers.length-1;
}
async function exportPng() {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const current = structuredClone(frame());
  ctx.fillStyle = current.background;
  ctx.fillRect(0,0,W,H);
  await document.fonts.ready;
  async function draw(asset,x,y,w,h,cover) {
    const image = new Image();
    image.src = imageUrl(asset);
    await image.decode();
    const ratio = (cover ? Math.max : Math.min)(w/image.width,h/image.height);
    const iw=image.width*ratio, ih=image.height*ratio;
    ctx.drawImage(image,x+(w-iw)/2,y+(h-ih)/2,iw,ih);
  }
  if(current.art){
    await draw(current.art,0,0,W,H,true);
    const shade=ctx.createLinearGradient(0,0,0,H);
    for(const [offset,color] of [[0,"#092820e6"],[.24,"#092820b3"],[.56,"#09282000"],[.72,"#092820d9"],[1,"#092820"]])shade.addColorStop(offset,color);
    ctx.fillStyle=shade;
    ctx.fillRect(0,0,W,H);
  }
  const nodes = [...card.querySelectorAll(".box")];
  for(const [i,item] of current.layers.entries()){
    if(item.type==="image"){
      await draw(item.asset,item.x+3,item.y+3,item.width-6,item.height-6,false);
      continue;
    }
    const copy=nodes[i].firstChild;
    const origin=copy.getBoundingClientRect();
    const walker=document.createTreeWalker(copy,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    const lines=new Map();
    while(walker.nextNode()){
      const text=walker.currentNode;
      let offset=0;
      for(const char of text.data){
        range.setStart(text,offset);
        offset+=char.length;
        range.setEnd(text,offset);
        if(char==="\n")continue;
        const rect=range.getBoundingClientRect();
        const row=Math.round((rect.top-origin.top)/(item.size*1.18*scale));
        lines.set(row,(lines.get(row)||"")+char);
      }
    }
    ctx.font=`${item.weight} ${item.size}px ${fonts[item.family]}`;
    ctx.textAlign=item.align;
    ctx.fillStyle=item.color;
    const x=item.x+(item.align==="center"?item.width/2:item.align==="right"?item.width-3:3);
    const m=ctx.measureText("가");
    const ascent=m.fontBoundingBoxAscent || item.size*.9;
    const baseline=(item.size*1.18-ascent-(m.fontBoundingBoxDescent || item.size*.24))/2+ascent;
    for(const [row,line] of lines)ctx.fillText(line.trimEnd(),x,item.y+3+row*item.size*1.18+baseline);
  }
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
  if(!blob)throw Error("PNG를 만들지 못했습니다.");
  const upload=await fetch("/api/admin/media",{method:"POST",headers:{"Content-Type":"image/png"},body:blob});
  if(!upload.ok)throw Error("완성 PNG를 저장하지 못했습니다.");
  const {id}=await upload.json();
  snapshot();
  frame().export=id;
  get("saved-png").href=imageUrl(id);
  get("saved-png").hidden=false;
  const link=document.createElement("a");
  const url=URL.createObjectURL(blob);
  link.href=url;
  link.download=`동네일보-카드-${active+1}.png`;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  note("PNG를 내려받았습니다. 작업을 저장하면 완성 파일도 연결됩니다.");
}
function action(id, callback) {
  get(id).onclick = async () => {
    try { await callback(); } catch (error) { note(error.message); }
  };
}
async function start(){
  const response=await fetch("/editor-assets/defaults.json");
  original=await response.json();
  openProject(cloneOriginal());
  dirty=false;
  await refreshList();
  new ResizeObserver(()=>{scale=get("frame").clientWidth/W;card.style.transform=`scale(${scale})`;}).observe(get("frame"));
  for(const [id,delta] of [["prev",-1],["next",1],["earlier",-1],["later",1]]){
    action(id,()=>{
      const target=active+delta;
      if(target<0||target>3)return;
      if(id==="earlier"||id==="later"){
        snapshot();
        [project.cards[active],project.cards[target]]=[project.cards[target],project.cards[active]];
      }
      active=target;
      selected=-1;
      render();
    });
  }
  get("project").onchange=async event=>{
    try{
      if(!event.target.value||!confirmDiscard())return refreshList();
      openProject(await api("projects/"+event.target.value));
    }catch(error){note(error.message);}
  };
  for(const [id,key] of [["article-title","title"],["article-url","url"]]){
    get(id).onchange=event=>{snapshot();project[key]=event.target.value.trim();metadata();};
  }
  get("box-list").onchange=event=>select(Number(event.target.value));
  get("background").onchange=event=>{snapshot();frame().background=event.target.value;render();};
  for(const field of fields){
    get(field).onchange=event=>{
      const item=layer();
      if(item?.type!=="text")return;
      snapshot();
      const old=item[field],oldSize=item.size;
      item[field]=field==="size"?Math.max(18,Math.min(200,Math.round(Number(event.target.value)||old))):field==="weight"?Number(event.target.value):event.target.value;
      const node=card.querySelectorAll(".box")[selected];
      position(node,item);
      if(!fitText(node,item)){item[field]=old;item.size=oldSize;position(node,item);}
      select(selected);
    };
  }
  get("upload").onchange=async event=>{
    const file=event.target.files[0];
    if(!file)return;
    try{
      if(file.size>8_000_000)throw Error("이미지는 8MB까지 올릴 수 있습니다.");
      const bitmap=await createImageBitmap(file);
      const response=await fetch("/api/admin/media",{method:"POST",headers:{"Content-Type":file.type},body:file});
      const value=await response.json();
      if(!response.ok)throw Error(value.error);
      snapshot();
      addImage(value.id,bitmap.width,bitmap.height);
      bitmap.close();
      render();
    }catch(error){note(error.message);}
    finally{event.target.value="";}
  };
  action("original",()=>{if(confirmDiscard()){openProject(cloneOriginal());refreshList();}});
  action("new-project",()=>{if(confirmDiscard()){openProject(fresh());refreshList();}});
  action("add-text",()=>{
    if(frame().layers.length>=16)throw Error("카드 한 장에는 항목을 최대 16개 넣을 수 있습니다.");
    snapshot();
    frame().layers.push({type:"text",name:"글자 상자",text:"텍스트",x:90,y:440,width:900,height:200,size:72,weight:700,color:"#17342c",align:"left",family:"sans"});
    selected=frame().layers.length-1;
    render();
  });
  action("remove-layer",()=>{if(layer()){snapshot();frame().layers.splice(selected,1);selected=-1;render();}});
  action("undo",()=>{const old=history.pop();if(old){({project,active,selected}=old);metadata();render();}});
  action("reset",()=>{
    snapshot();
    frame().layers=[];
    frame().art="";
    frame().background="#fbf6ef";
    selected=-1;
    render();
  });
  get("reset").textContent="이 카드 비우기";
  action("save",async()=>{
    const button=get("save");
    button.disabled=true;
    try{
      const result=await api("projects",jsonRequest("POST",project));
      Object.assign(project,result);
      for(const old of history){old.project.id=result.id;old.project.version=result.version;}
      dirty=false;
      await refreshList();
      note("저장했습니다.");
    }finally{button.disabled=false;}
  });
  action("delete",async()=>{
    if(!project.id)return note("저장한 작업을 선택해 주세요.");
    if(!confirm("이 작업을 삭제할까요?"))return;
    await api("projects/"+project.id,jsonRequest("DELETE",{version:project.version}));
    openProject(fresh());
    await refreshList();
    note("삭제했습니다.");
  });
  action("png",exportPng);
}
start().catch(error=>note(error.message));
