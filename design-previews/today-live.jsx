import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TodayView } from '../src/components/TodayView';

const today = '2026-12-27';
const papers = [
  ['A 纯白', '#ffffff'],
  ['B 麦纸', '#faf3e6'],
  ['C 浅竹', '#eef5ee'],
  ['D 雾蓝', '#eff4f9'],
  ['原色', '#fffefa']
];
const samples = [
  ['10:46', 'cutoff', ['睡觉（03:37–10:39）']],
  ['11:06', 'cutoff', ['买云饺（￥10.13）', '看视频'], '今天风很大，坐在窗边喝完了最后一口热汤。'],
  ['11:07', 'now', ['想到一个新功能，写完记录后自动同步']],
  ['11:31', 'start', ['沿江散步'], '阳光落在江面上，像一层碎银。'],
  ['11:35', 'cutoff', ['收到了两个柑橘，回送了两瓶牛奶']],
  ['11:47', 'cutoff', ['喝牛奶', '读早报']],
  ['12:00', 'start', ['整理 LifeLog 网页端的设计草稿']],
  ['12:26', 'cutoff', ['吃午饭']],
  ['14:18', 'now', ['在图书馆靠窗的位置读书'], '书里夹着上次借书时的车票。'],
  ['09:12', 'start', ['去公园散步'], '', '2026-12-26']
];
function seed() {
  return samples.map(([time,mode,items,note='',dayKey=today],i)=>{
    const observedAt=Date.parse(dayKey+'T'+time+':00Z');
    const base={dayKey,mode,items,note,location:'株洲',background:null,observedAt,offsetMinutes:0,
      updatedAt:observedAt,deletedAt:null,rev:1,updatedBy:'示例'};
    const history=i===1 ? [{...base,items:['买早餐'],note:''}] : [];
    return {...base,id:String(i),history,createdAt:observedAt,rev:history.length+1};
  });
}
function Demo(){
  const [entries,setEntries]=useState(seed);
  useEffect(()=>{document.querySelector('#entry-8 .agenda-row')?.click()},[]);
  const [layout,setLayout]=useState('D');
  const [paper,setPaper]=useState(papers[0][1]);
  const [day,setDay]=useState(today);
  const [message,notify]=useState('');
  useEffect(()=>{
    if(!message)return;
    const timer=setTimeout(()=>notify(''),2400);
    return ()=>clearTimeout(timer);
  },[message]);
  const api={
    entries,legacyDocuments:[],
    async editExisting(id,draft){
      setEntries(rows=>rows.map(({history,...entry})=>entry.id===id
        ? {...entry,...draft,rev:entry.rev+1,updatedAt:Date.now(),history:[...history,entry]}
        : {...entry,history}));
    },
    async removeExisting(id){setEntries(rows=>rows.filter(row=>row.id!==id))}
  };
  return <>
    <div className="demo-bar"><span>互动体验 · 示例记录仅在本页生效，刷新即可还原</span>
      <button className="soft-button small" onClick={()=>location.reload()}>重置示例</button></div>
    <div className="variants papers" role="group" aria-label="主卡片配色">
      {papers.map(([label,color])=>
        <button key={color} aria-pressed={paper===color} onClick={()=>setPaper(color)}>
          <span style={{background:color}}/>{label}
        </button>)}
    </div>
    <details><summary>时段标题对比</summary>
    <div className="variants" role="group" aria-label="时段标题对比">
      {['D　居中紧凑','B　时间轴分组','A　两端对齐','C　简洁标签','原版'].map(label=>{
        const id=label[0];
        return <button key={id} aria-pressed={layout===id} onClick={()=>setLayout(id)}>{label}</button>
      })}
    </div>
    </details>
    <div data-layout={layout} style={{'--today-paper-bg':paper===papers[0][1] ? undefined : paper}} className={layout==='D' ? undefined : 'alternate'}>
      <TodayView api={api} todayKey={today} dayKey={day} onDayChange={setDay}
        showToast={notify} onOpenReview={()=>notify('此体验页仅展示「今日」的示例记录。')}/>
    </div>
    {message && <div className="demo-message" role="status">{message}</div>}
  </>;
}
createRoot(document.querySelector('#demo')).render(<Demo/>);
