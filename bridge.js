import { FIELD, PRESETS, assertSource, cover, openCard, read, output, packageFile, summary } from './core.js';

function requireState(ok,message) { if(!ok) throw new Error(message); }
export function marker(card) { return card?.data?.extensions?.[FIELD]; }
export function working(card) { return marker(card)?.mode==='work'; }
function cleanScripts(list) {
    requireState(Array.isArray(list),'无法确认酒馆助手脚本结构，已停止分享');
    return list.map(item=>{
        requireState(item?.type==='script'||item?.type==='folder','暂不支持这种脚本格式，已停止分享');
        const copy={};
        for(const k of ['type','name','id','info','enabled','color','icon','content','export_with'])
            if(Object.hasOwn(item,k)) copy[k]=item[k];
        if(item.type==='folder') {
            const key=Array.isArray(item.scripts)?'scripts':'children';
            copy[key]=cleanScripts(item[key]);
        } else {
            copy.data=item.export_with?.data===true ? (item.data??{}) : {};
            copy.button=item.export_with?.button===true ? item.button : {enabled:false,buttons:[]};
        }
        return copy;
    });
}
// 从角色文件生成可分享副本，不读取 chat、chatMetadata、消息变量或全局世界书。
export function prepareShare(card,extras=false) {
    const src=structuredClone(card), d=src.data, x=d.extensions||{};
    if(!working(src)) assertSource(src);
    const face=cover(working(src)?x[FIELD].face:{...PRESETS.guide,name:d.name});
    const allowed=['world','depth_prompt','talkativeness','regex_scripts','tavern_helper','chub','v2_spec','character_version'];
    const other=Object.keys(x).filter(k=>!allowed.includes(k)&&![FIELD,'fav','TavernHelper_scripts','TavernHelper_characterScriptVariables'].includes(k));
    const extensions={};
    for(const k of [...allowed,...(extras?other:[])]) {
        if(Object.hasOwn(x,k)) Object.defineProperty(extensions,k,{value:x[k],enumerable:true,writable:true});
    }
    requireState(!x.TavernHelper_scripts?.length,'请先使用酒馆助手迁移旧格式脚本');
    if(x.tavern_helper) extensions.tavern_helper={scripts:cleanScripts(x.tavern_helper.scripts??[]),variables:{}};
    const data={extensions};
    for(const key of ['name','description','personality','scenario','first_mes','mes_example',
        'creator_notes','system_prompt','post_history_instructions','alternate_greetings','tags',
        'creator','character_version','character_book','group_only_greetings','nickname','creator_notes_multilingual','source','assets']){
        if(Object.hasOwn(d,key)) data[key]=d[key];
    }
    return {card:{spec:src.spec,spec_version:src.spec_version,data},face,other};
}
export function createBridge({context,host,utils,ask,studio}) {
    function current() {
        const ctx=context();
        requireState(!ctx.groupId,'请切换到单个角色再操作');
        return ctx.characters[ctx.characterId];
    }
    async function ingest(file,target=null) {
        const avatar=target?.avatar;
        if(target) requireState(avatar && current()?.avatar===avatar,'请先选中要更新的角色');
        const source=await read(file);
        const {card,face}=await openCard(source.card);
        const info=summary(card), trace=source.image?.trace;
        const ok=await ask(target?'用「'+card.data.name+'」更新「'+target.name+'」？':'导入「'+card.data.name+'」',[
            ...(trace?['检测到社区溯源记录，工作副本和再次保护分享的 PNG 会保留该记录。']:[]),
            target?'将覆盖 '+avatar+' 的角色设定和本地修改，保留原聊天记录。请确认选对角色。':'将新建角色。如需保留旧聊天，请取消并使用「更新当前角色」。',
            '备用开场 '+info.alt+'   ·   世界书条目 '+info.book+'   ·   正则 '+info.regex+'   ·   脚本 / 文件夹 '+info.scripts,
            '会把可读工作副本保存到当前酒馆（'+location.host+'）。远程酒馆的主机也会收到正文。不会上传到折页服务。明文副本可被其他导出方式读取。',
            info.web?'卡中含网址，部分内容可能依赖网络。':'请只导入可信作者的卡。',
            '扩展不会执行卡内代码。脚本与正则仍由酒馆和已安装插件按原有权限管理。'
        ],target?'确认覆盖角色':'确认导入');
        if(!ok) return;
        const app=await host();
        requireState(typeof app.processDroppedFiles==='function','此版本缺少角色卡导入接口');
        const id=crypto.randomUUID();
        card.data.extensions??={};
        card.data.extensions[FIELD]={mode:'work',v:1,id,face,...(trace?{trace}:{})};
        // 酒馆导入后会直接遍历标签。旧卡可能省略该字段。
        card.data.tags??=[];
        card.data.alternate_greetings??=[];
        const before=new Set(context().characters.map(c=>c?.avatar));
        const restored=output(card,source.image);
        if(target) {
            const selected=current();
            requireState(selected?.avatar===avatar && selected.chat===target.chat,'角色或聊天已切换，已停止更新');
            requireState(typeof app.openCharacterChat==='function','当前版本缺少聊天恢复接口');
            const names=await app.processDroppedFiles([restored],new Map([[restored,avatar]]));
            requireState(names?.length===1 && names[0]===avatar,'未能确认替换，请检查角色列表');
            const ctx=context();
            if(ctx.getOneCharacter) await ctx.getOneCharacter(avatar);
            requireState(marker(ctx.characters.find(c=>c?.avatar===avatar))?.id===id,'未能核实更新结果，请刷新角色列表');
            if(ctx.groupId || ctx.characters[ctx.characterId]?.avatar!==avatar) return '已更新，请回到原角色打开历史聊天。';
            if(target.chat) await app.openCharacterChat(target.chat);
            return '已更新「'+card.data.name+'」，沿用原角色的聊天记录。';
        }
        await app.processDroppedFiles([restored]);
        const ctx=context();
        const added=ctx.characters.filter(c=>c?.avatar&&!before.has(c.avatar));
        for(const c of added) {
            if(c.shallow && typeof ctx.getOneCharacter==='function') await ctx.getOneCharacter(c.avatar);
        }
        const matches=context().characters.filter(c=>marker(c)?.id===id);
        requireState(matches.length===1 && !before.has(matches[0].avatar),'未能确认导入结果，请检查角色列表再重试。原文件未改动');
        return '已导入「'+matches[0].name+'」。请在角色面板核对世界书绑定和脚本权限。';
    }
    async function share(format) {
        requireState(['png','json'].includes(format),'仅支持 PNG 和 JSON');
        const initial=current(), stamp=marker(initial);
        requireState(initial?.avatar,'请先打开角色编辑面板');
        requireState(!stamp || (working(initial)&&stamp.id),'请先用折页导入受保护原文件');
        const avatar=initial.avatar, id=stamp?.id;
        function same() {
            const c=current();
            requireState(c?.avatar===avatar && marker(c)?.id===id,'角色已切换，分享已停止');
            return c;
        }
        const app=await host();
        const ctx=context();
        same();
        const action=document.querySelector('#form_create')?.getAttribute('actiontype');
        requireState(action!=='createcharacter','请先保存新角色并选中它');
        if(action==='editcharacter') {
            // 原生保存函数也可能捕获错误并正常返回。必须收到当前角色的保存确认。
            let confirmed=false;
            const event=ctx.eventTypes.CHARACTER_EDITED;
            const listener=payload=>{
                const c=payload?.detail?.character;
                if(c?.avatar===avatar && marker(c)?.id===id) confirmed=true;
            };
            ctx.eventSource.on(event,listener);
            try { await app.createOrEditCharacter(); }
            finally { ctx.eventSource.removeListener(event,listener); }
            same();
            requireState(confirmed,'没有收到角色保存确认，已取消分享');
        }
        const saved=same();
        const response=await fetch('/api/characters/export',{
            method:'POST',headers:ctx.getRequestHeaders(),cache:'no-store',
            body:JSON.stringify({avatar_url:avatar,name:saved.name,format})
        });
        requireState(response.ok,'酒馆未能导出当前角色');
        const source=await read(await response.blob());
        same();
        requireState(source.format===format && marker(source.card)?.id===id,'酒馆返回的文件不匹配，已停止分享');
        const preview=prepareShare(source.card), d=preview.card.data;
        const trace=marker(source.card)?.trace ?? source.image?.trace;
        const notes=(trace?(source.image?'将保留社区溯源记录。':'JSON 不包含 PNG 溯源块。'):'')+'将分享已保存的角色、正则、允许导出的脚本数据和卡内世界书「'+(d.character_book?.name||'无名或未绑定')+'」，不含聊天记录。请检查私人内容。'+(source.image?'头像公开可见。':'');
        const submit=async options=>{
            same();
            const {card}=options.extras?prepareShare(source.card,true):preview;
            const image=source.image && {...source.image,trace};
            const file=await packageFile({card,image},options.face);
            const api=await utils();
            same();
            requireState(typeof api.download==='function','当前酒馆没有可用的下载接口');
            const result=await api.download(file,file.name,file.type,{throwOnFailure:true});
            if(result?.delivered===false||result?.cancelled||result?.canceled) return '未完成保存，请检查保存位置';
            return '受保护文件已交给酒馆下载，请检查保存位置。';
        };
        const title='保护分享「'+d.name+'」 · '+format.toUpperCase();
        const choice=working(source.card)
            ? await ask(title,['沿用原作者的公开扉页「'+preview.face.name+'」。',notes],'封装并下载',preview.other)
            : await ask('是否设置整蛊角色？',[title,'设置后可编辑公开扉页。不设置将使用角色名和默认阅读说明。',notes],'设置整蛊角色',preview.other,'不设置，直接下载');
        if(!choice) return;
        same();
        if(working(source.card)||choice.direct) return submit({face:preview.face,extras:choice.extras});
        return studio({file:output(preview.card,source.image),face:PRESETS.joke,
            extras:preview.other,includeExtras:choice.extras,notes,submit});

    }
    return {ingest,share};
}
