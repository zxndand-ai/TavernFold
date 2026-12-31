// 同一份源码在浏览器、构建出的单文件工具和酒馆扩展中使用。无网络、无持久化。
export const FIELD = 'tavern_fold';
export const LIMIT = 40 * 1024 * 1024;
const MAX_JSON = 7 * 1024 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const pngSig = Uint8Array.of(137,80,78,71,13,10,26,10);
const mime = { png:'image/png', json:'application/json' };
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
function check(value, message) { if (!value) throw new Error(message); }
function join(parts) {
    const out = new Uint8Array(parts.reduce((n,p)=>n+p.length,0));
    let pos=0;
    for (const part of parts) { out.set(part,pos); pos+=part.length; }
    return out;
}
function b64(bytes) {
    let s='';
    for(let i=0;i<bytes.length;i+=16384) s+=String.fromCharCode(...bytes.subarray(i,i+16384));
    return btoa(s);
}
function un64(s) {
    check(typeof s==='string' && s.length<=LIMIT,'数据块超出限制');
    const raw=atob(s), bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
    return bytes;
}
const crcTable=Uint32Array.from({length:256},(_,v)=>{
    for(let i=0;i<8;i++) v=(v>>>1)^((v&1)?0xedb88320:0);
    return v;
});
function crc(bytes) {
    let x=0xffffffff;
    for(const byte of bytes) x=(x>>>8)^crcTable[(x^byte)&255];
    return (~x)>>>0;
}
function textChunk(keyword,value) {
    return pngChunk('tEXt',enc.encode(keyword+'\0'+value));
}
function pngChunk(type,data) {
    const out=new Uint8Array(data.length+12);
    const view=new DataView(out.buffer);
    view.setUint32(0,data.length);
    out.set(enc.encode(type),4);
    out.set(data,8);
    view.setUint32(out.length-4,crc(out.subarray(4,-4)));
    return out;
}
// 只复制已知图像块，避免遗留其他 tEXt / iTXt / zTXt 版本、EXIF 或尾随文件。
const imageTypes=new Set(['IHDR','PLTE','IDAT','tRNS','sRGB','gAMA','cHRM','pHYs','sBIT','bKGD','acTL','fcTL','fdAT']);
function parsePng(bytes) {
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const metadata=new Map(), pixels=[], trace={};
    let end, idat=false;
    for(let offset=8,count=0;offset+12<=bytes.length;count++){
        const n=view.getUint32(offset), next=offset+n+12;
        check(next<=bytes.length && count<50000,'PNG 块长度异常');
        const type=dec.decode(bytes.subarray(offset+4,offset+8));
        const data=bytes.subarray(offset+8,next-4);
        check(crc(bytes.subarray(offset+4,next-4))===view.getUint32(next-4),'PNG 校验失败，请选择未损坏的原图');
        if(!count) check(type==='IHDR' && n===13,'PNG 缺少图像头');
        if(type==='IEND'){ end=bytes.subarray(offset,next); break; }
        if(type==='IDAT') idat=true;
        if(type==='trAc' && n>0 && n<=6000) {
            check(!trace.block,'PNG 溯源块重复');
            trace.block=b64(data);
        }
        if(type==='tEXt' && n===47 && String.fromCharCode(...data.subarray(0,15))==='Babel_Trace_ID\0'){
            check(!trace.babel,'PNG 溯源 ID 重复');
            trace.babel=b64(data);
        }
        if(imageTypes.has(type)) pixels.push(bytes.subarray(offset,next));
        if(['tEXt','iTXt','zTXt'].includes(type)){
            const split=data.indexOf(0);
            const key=split>0 && split<80?String.fromCharCode(...data.subarray(0,split)).toLowerCase():'';
            if(key==='chara'||key==='ccv3'){
                check(type==='tEXt','检测到非标准 PNG 卡块，请先用酒馆重新导出标准 PNG 或 JSON');
                check(!metadata.has(key),'同名卡块重复，请从酒馆重新导出');
                metadata.set(key,data.subarray(split+1));
            }
        }
        offset=next;
    }
    check(end && idat && end.byteLength===12,'PNG 图像不完整');
    const block=metadata.get('ccv3')||metadata.get('chara');
    check(block,'图片里没有角色卡数据，请选择原始 PNG，勿用截图');
    return {text:dec.decode(un64(dec.decode(block))),image:{pixels,end,trace:Object.keys(trace).length?trace:undefined}};
}
function validate(card) {
    check(object(card) && object(card.data) && typeof card.data.name==='string' && card.data.name.trim(),
        '需要带有角色名的 V2 / V3 角色卡，不能直接使用世界书');
    check(['chara_card_v2','chara_card_v3'].includes(card.spec),'仅支持标准 V2 / V3 角色卡');
    const d=card.data;
    check(typeof d.first_mes==='string' && typeof d.description==='string','卡片缺少开场白或描述字段');
    check(d.extensions==null || object(d.extensions),'角色扩展字段格式错误');
    if(d.character_book) check(Array.isArray(d.character_book.entries),'世界书条目格式错误');
    return card;
}
export function parse(bytes) {
    check(bytes?.length && bytes.length<=LIMIT,'请选择不超过 40 MiB 的非空文件');
    let text,image=null;
    if(pngSig.every((v,i)=>bytes[i]===v)) ({text,image}=parsePng(bytes));
    else text=dec.decode(bytes);
    let card;
    try { card=JSON.parse(text); } catch { throw new Error('无法解析角色卡，请选择 PNG 或 JSON 原文件'); }
    // 社区在封装之后附加的独立注释。只识别整字段且与 PNG 二进制块一致的记录。
    const trace=image?.trace, scenario=card?.data?.scenario;
    if(trace?.block && card?.data?.extensions?.[FIELD]?.body && typeof scenario==='string'
        && /^\{\{\/\/[a-f0-9]{16}:[A-Za-z0-9+/]{1,8000}\}\}$/.test(scenario)){
        check(scenario.slice(21,-2)===trace.block.replace(/=+$/,''),'溯源注释与 PNG 记录不一致，请重新获取社区原图');
        trace.comment=scenario;
        card.data.scenario='';
    }
    return {card:validate(card),image,format:image?'png':'json'};
}
export async function read(file) {
    check(file && file.size<=LIMIT,'请先选择文件，最大 40 MiB');
    return parse(new Uint8Array(await file.arrayBuffer()));
}
export function encode(card,image) {
    const trace=image?.trace, chunks=[];
    if(trace?.babel){
        check(typeof trace.babel==='string' && trace.babel.length===64,'溯源 ID 格式异常');
        const data=un64(trace.babel);
        check(data.length===47 && String.fromCharCode(...data.subarray(0,15))==='Babel_Trace_ID\0','溯源 ID 格式异常');
        chunks.push(pngChunk('tEXt',data));
    }
    if(trace?.block){
        check(typeof trace.block==='string' && trace.block.length<=8000,'溯源块格式异常');
        const data=un64(trace.block);
        check(data.length && b64(data)===trace.block,'溯源块格式异常');
        chunks.push(pngChunk('trAc',data));
        if(trace.comment && card.data.extensions?.[FIELD]?.body){
            check(typeof trace.comment==='string' && /^\{\{\/\/[a-f0-9]{16}:/.test(trace.comment)
                && trace.comment.slice(21)===trace.block.replace(/=+$/,'')+'}}' && card.data.scenario==='','溯源注释与扉页不匹配');
            card={...card,data:{...card.data,scenario:trace.comment}};
        }
    }
    const bytes=enc.encode(JSON.stringify(card));
    if(!image) return bytes;
    const data=b64(bytes);
    const parts=[pngSig,...image.pixels,textChunk('chara',data)];
    if(card.spec==='chara_card_v3') parts.push(textChunk('ccv3',data));
    parts.push(...chunks,image.end);
    check(parts.reduce((n,p)=>n+p.length,0)<=LIMIT,'成品超过 40 MiB，请缩小原图或改用 JSON');
    return join(parts);
}
export function output(card,image,suffix='') {
    const format=image?'png':'json';
    const base=card.data.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().slice(0,75)||'角色卡';
    return new File([encode(card,image)],base+suffix+'.'+format,{type:mime[format]});
}
export const PRESETS={
    guide:{name:'折页 · 阅读说明',description:'这是为 SillyTavern 和 TauriTavern 制作的受保护角色卡。',first_mes:'请安装「折页」扩展，点击「导入折页」，重新选择这份原文件。'},
    joke:{name:'茶水间管理员',description:'你是一位热心的酒馆管理员，随身带着保温杯和一本厚厚的安装手册。',first_mes:'管理员把保温杯往桌上一放。\n“来都来了，先翻到《酒馆安装指南》第 1 页。茶，还是咖啡？”'}
};
function plain(str,max) {
    return String(str??'').replace(/[<>［］\[\]{}]/g,c=>({'<':'＜','>':'＞','[':'［',']':'］','{':'｛','}':'｝'}[c]||c)).replace(/\0/g,'').trim().slice(0,max);
}
// 外层永远以白名单重新构造。自定义占位卡不继承原始扩展、宏、外链图片或脚本。
export function cover(input) {
    const data={};
    for(const key of ['name','description','personality','scenario','first_mes','mes_example']){
        data[key]=plain(input?.[key],key==='name'?80:8000);
    }
    check(data.name && data.first_mes,'公开卡名和占位开场白不能为空');
    const entries=input?.character_book?.entries;
    if(Array.isArray(entries) && entries.length){
        check(entries.length<=60,'占位世界书最多 60 条');
        data.character_book={name:plain(input.character_book.name,100)||'折页小册',extensions:{},entries:entries.map((e,id)=>({
            id,keys:Array.isArray(e.keys)?e.keys.slice(0,20).map(k=>plain(k,100)):[],
            content:plain(e.content,3000),enabled:e.enabled!==false,constant:e.constant===true,
            insertion_order:id+1,use_regex:false,extensions:{}
        }))};
    }
    check(enc.encode(JSON.stringify(data)).length<=131072,'公开占位内容超过 128 KiB，请精简');
    return data;
}
export function assertSource(card) {
    validate(card);
    const x=card.data.extensions||{};
    check(!(FIELD in x),'这是折页成品或工作副本，请使用原始卡或酒馆中的受保护分享');
    check(!JSON.stringify(x.tavern_helper?.scripts||[]).includes('whole-card-restore-tavern-helper'),
        '旧版自恢复卡请从未加密的原卡重新制作');
}
export function summary(card) {
    const d=card.data,x=d.extensions||{};
    return {book:d.character_book?.entries?.length||0,regex:x.regex_scripts?.length||0,
        scripts:(x.tavern_helper?.scripts?.length||0)+(x.TavernHelper_scripts?.length||0),
        alt:d.alternate_greetings?.length||0,web:/https?:\/\//i.test(JSON.stringify(d))};
}
// 无口令的公开格式。随机盐用于每次独立派生，公开域标识不是秘密，不提供对有意读取者的保密性。
const domain='TavernFold/1 · offline community distribution';
async function key(salt) {
    check(globalThis.crypto?.subtle,'当前页面不支持 Web Crypto，请使用本机浏览器或 HTTPS 酒馆');
    const base=await crypto.subtle.importKey('raw',enc.encode(domain),'HKDF',false,['deriveKey']);
    return crypto.subtle.deriveKey({name:'HKDF',salt,info:enc.encode('card'),hash:'SHA-256'},base,
        {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function params(iv,face) {
    return {name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify([domain,face])),tagLength:128};
}
export async function seal(card,config) {
    assertSource(card);
    const face=cover(config);
    const data=enc.encode(JSON.stringify(card));
    check(data.length<=MAX_JSON,'角色卡正文超过 7 MiB，请精简内嵌资源');
    check(globalThis.crypto?.subtle,'当前环境不支持本地加密，请使用本机浏览器或 HTTPS');
    const salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
    const encrypted=await crypto.subtle.encrypt(params(iv,face),await key(salt),data);
    const packet={v:1,salt:b64(salt),iv:b64(iv),body:b64(new Uint8Array(encrypted))};
    return {spec:'chara_card_v3',spec_version:'3.0',data:{...face,creator_notes:'请用折页扩展导入原文件。',system_prompt:'',
        post_history_instructions:'',alternate_greetings:[],tags:[],creator:'',character_version:'1',extensions:{[FIELD]:packet}}};
}
export async function openCard(card) {
    validate(card);
    const p=card.data.extensions?.[FIELD];
    check(p?.v===1 && typeof p.body==='string','请选用折页 v1 的受保护原文件');
    const face=cover(card.data);
    const salt=un64(p.salt),iv=un64(p.iv),body=un64(p.body);
    check(salt.length===32 && iv.length===12 && body.length<=MAX_JSON+16,'封装格式异常');
    const k=await key(salt);
    let result;
    try {result=JSON.parse(dec.decode(await crypto.subtle.decrypt(params(iv,face),k,body)));}
    catch {throw new Error('校验失败，内容可能已损坏或被修改，请重新取得原文件');}
    assertSource(result);
    return {card:result,face};
}
export async function packageFile(source,face) {
    const sealed=await seal(source.card,face);
    const file=output(sealed,source.image,' (折页)');
    const back=await openCard((await read(file)).card);
    check(JSON.stringify(back.card)===JSON.stringify(source.card),'成品自检未通过，已停止输出');
    return file;
}
