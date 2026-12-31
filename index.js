import {createBridge, working} from './bridge.js';

function tag(name,attrs={},label='') {
    const el=document.createElement(name);
    Object.assign(el,attrs);
    el.textContent=label;
    return el;
}
function ask(title,lines,action,extras=[],directLabel) {
    return new Promise(resolve=>{
        const modal=tag('dialog',{className:'tf-confirm'});
        modal.append(tag('small',{},'折页   /   TAVERN FOLD'),tag('h2',{},title));
        for(const line of lines) modal.append(tag('p',{},line));
        const box=tag('input',{type:'checkbox'});
        if(extras.length) {
            const row=tag('label');
            row.append(box,document.createTextNode(' 包含额外扩展字段（可能有私人数据） '+extras.join('、')));
            modal.append(row);
        }
        const actions=tag('div',{className:'tf-actions'});
        actions.append(tag('button',{type:'button',onclick:()=>modal.close()},'取消'),
            tag('button',{type:'button',onclick:()=>modal.close('ok')},action));
        modal.append(actions);
        if(directLabel) actions.insertBefore(tag('button',{type:'button',onclick:()=>modal.close('direct')},directLabel),actions.lastChild);
        modal.onclose=()=>{
            modal.remove();
            resolve(['ok','direct'].includes(modal.returnValue)?{extras:box.checked,direct:modal.returnValue==='direct'}:null);
        };
        document.body.append(modal);
        modal.showModal();
    });
}
async function studio(params) {
    const {default:html}=await import('./studio-page.js');
    return new Promise((resolve,reject)=>{
        const modal=tag('dialog',{className:'tf-studio'});
        const frame=tag('iframe',{title:'折页 · 角色卡封装台'});
        const close=tag('button',{type:'button',onclick:()=>modal.close()},'关闭');
        modal.append(close,frame);
        modal.onclose=()=>{modal.remove();resolve();};
        modal.oncancel=e=>{if(close.disabled)e.preventDefault();};
        frame.onload=async()=>{
            try {
                const bind=frame.contentWindow.bindTavernFold;
                if(!bind) throw Error('封装台加载失败，请更新完整扩展并刷新');
                await bind(params,async options=>{
                    close.disabled=true;
                    try {resolve(await params.submit(options));modal.close();}
                    finally {close.disabled=false;}
                });
            } catch(err){reject(err);modal.close();}
        };
        frame.srcdoc=html;
        document.body.append(modal);
        modal.showModal();
    });
}
const context=()=>globalThis.SillyTavern.getContext();
const api=createBridge({context,host:()=>import('../../../../script.js'),
    utils:()=>import('../../../utils.js'),ask,studio});
let busy=false;
function notify(message,bad=false) {
    const text=String(message).slice(0,360);
    const label=document.getElementById('tf-result');
    if(label) label.textContent=text;
    // 不把来自卡片的字符串交给 HTML 渲染器。
    const el=tag('div',{className:'tf-message',role:'status'},text);
    if(bad) el.classList.add('tf-bad');
    document.body.append(el);
    setTimeout(()=>el.remove(),6000);
}
async function run(task) {
    if(busy) {notify('上一项操作尚未结束');return;}
    busy=true;
    try {
        const result=await task();
        if(result) notify(result);
    } catch(e) {notify(e.message||'操作失败，原文件未改动',true);}
    finally {busy=false;}
}
function choose(update=false) {
    const ctx=context(), c=ctx.characters[ctx.characterId];
    if(update && (ctx.groupId || !c?.avatar)) return notify('请先选中要更新的单个角色',true);
    const target=update?{avatar:c.avatar,name:c.name,chat:c.chat}:null;
    const file=tag('input',{type:'file',accept:'.png,.json,image/png,application/json',hidden:true});
    file.onchange=()=>{
        const selected=file.files[0];file.remove();
        if(selected) run(()=>api.ingest(selected,target));
    };
    file.oncancel=()=>file.remove();
    document.body.append(file);
    file.click();
}
function init() {
    if(document.getElementById('tf-panel')) return;
    const panel=tag('div',{id:'tf-panel'});
    const drawer=tag('div',{className:'inline-drawer'});
    const header=tag('div',{className:'inline-drawer-toggle inline-drawer-header'});
    header.append(tag('b',{},'折页 · 受保护角色卡'),tag('div',{className:'inline-drawer-icon fa-solid fa-circle-chevron-down down'}));
    const content=tag('div',{className:'inline-drawer-content'});
    drawer.append(header,content);
    panel.append(drawer);
    content.append(tag('p',{},'打开角色编辑面板即可保护分享。导入会新建角色，更新会保留聊天。酒馆内保存可读副本。'));
    const row=tag('div',{className:'tf-actions'});
    row.append(tag('button',{type:'button',onclick:()=>choose()},'导入折页'),
        tag('button',{type:'button',onclick:()=>choose(true)},'更新当前角色'));
    for(const ext of ['png','json']){
        row.append(tag('button',{type:'button',onclick:()=>run(()=>api.share(ext))},'保护分享 '+ext.toUpperCase()));
    }
    content.append(row,tag('p',{id:'tf-result',role:'status'}));
    const area=document.querySelector('#extensions_settings2, #extensions_settings');
    area?.append(panel);
    const button=tag('button',{type:'button',id:'tf-import',title:'导入折页',className:'menu_button fa-solid fa-book-open',onclick:()=>choose()});
    button.setAttribute('aria-label','导入折页');
    document.getElementById('rm_buttons_container')?.append(button);
    const menu=document.getElementById('char-management-dropdown');
    const ctx=context();
    if(menu && ctx.eventTypes.CHARACTER_MANAGEMENT_DROPDOWN) {
        menu.append(tag('option',{id:'tf-share'},'折页 · 保护分享 PNG'));
        menu.append(tag('option',{id:'tf-update'},'折页 · 更新当前角色'));
        ctx.eventSource.on(ctx.eventTypes.CHARACTER_MANAGEMENT_DROPDOWN,id=>{
            if(id==='tf-share') run(()=>api.share('png'));
            if(id==='tf-update') choose(true);
        });
    }
    // 只处理标记工作副本的角色导出选项，不接管其他角色、聊天、网络或文件操作。
    document.getElementById('export_format_popup')?.addEventListener('click',e=>{
        const option=e.target.closest('.export_format');
        if(!option) return;
        const c=context();
        if(c.groupId || !working(c.characters[c.characterId])) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const popup=document.getElementById('export_format_popup');
        if(popup?.hidePopover && popup.matches(':popover-open')) popup.hidePopover();
        run(()=>api.share(option.dataset.format));
    },true);
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init,{once:true});
else init();
