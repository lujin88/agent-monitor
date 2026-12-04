// 走路角色层：index.html 和 walk.html 共用。配置在 seats.json 的 walkers 里。
// 帧图是 160×255 透明 PNG，一圈 8 帧。r9 出来只换 actors/walk/ 下的 PNG，不改这里。
//
// 原地走（mode:'stay'）：只换帧。
// 巡线走（mode:'patrol'）：每一步让「落地的那只脚」在地板上不动，所以身体不是匀速，
//   而是每帧跳到那一帧该在的位置（量的是帧图里落地脚的位置，不是估的速度）。
//   一圈 8 帧 = 两步，每步 4 帧；offs 是这一步里第 1~4 帧身体比第 1 帧多走了几像素（帧图像素），
//   stride 是一步身体走的总距离。转身只在「双脚都落地」的那一帧（步与步的交界）翻面，
//   那一帧左右脚大致对称，翻面时脚不跳。
(function(){
  const pct=(v,t)=>(v/t*100).toFixed(4)+'%';
  window.initWalkers=function(frame,room,opts){
    const avoid=opts&&opts.avoid; // 固定在底部的工具条：巡线的脚底不能落到它下面
    const list=room.walkers||[];
    const W=room.width,H=room.height;
    const reduce=matchMedia('(prefers-reduced-motion:reduce)');
    const layer=document.createElement('div');
    layer.className='walkers';layer.style.cssText='position:absolute;inset:0;z-index:4;pointer-events:none';
    frame.appendChild(layer);
    const ws=list.map(s=>{
      const sc=s.sc,fw=s.w,fh=s.h,[footX,footY]=s.foot;
      const el=document.createElement('div');
      el.className='walker';el.dataset.walker=s.id;
      el.style.cssText='position:absolute;margin:0;padding:0;width:'+pct(fw*sc,W)+';height:'+pct(fh*sc,H);
      const shadow=document.createElement('span');
      shadow.style.cssText='position:absolute;left:18%;right:18%;bottom:-1%;height:4%;border-radius:50%;background:#3a1f0f33';
      el.append(shadow);
      const frames=Array.from({length:8},(_,i)=>{
        const im=new Image();im.alt='';im.src=s.dir+'frame-'+(i+1)+'.png';
        im.style.cssText='position:absolute;inset:0;width:100%;height:100%;image-rendering:pixelated;visibility:'+(i?'hidden':'visible');
        el.append(im);return im;
      });
      layer.append(el);
      const w={s,el,frames,cur:0,n:-1,flip:false,fy:s.fy,from:s.from,L:s.steps};
      // c = 身体中心（帧图正中）在底图里的 x。脚底 y 固定。
      w.place=(c,flip)=>{
        el.style.left=pct(c-fw/2*sc,W);
        el.style.top=pct(w.fy-footY*sc,H);
        el.style.transform=flip?'scaleX(-1)':'';
      };
      w.at=n=>{
        if(s.mode!=='patrol')return {c:s.fx,flip:false};
        const L=w.L,m=n%(4*L*2),leg=m>=4*L?1:0,k=m%(4*L),step=Math.floor(k/4),ph=k%4;
        const d=(step*s.stride+s.offs[ph])*sc,total=L*s.stride*sc;
        return leg?{c:w.from+total-d,flip:true}:{c:w.from+d,flip:false};
      };
      w.set=n=>{
        if(n===w.n)return;w.n=n;w.last=n;
        const i=n%8;
        if(i!==w.cur){frames[w.cur].style.visibility='hidden';frames[i].style.visibility='visible';w.cur=i}
        const p=w.at(n);w.place(p.c,p.flip);
      };
      w.set(0);
      return w;
    });
    // 巡线的脚底 y：取配置值和「工具条上沿再往上留 14 屏幕像素」里更高的那个。
    // 画面按底边对齐，所以屏幕底边往上 d 像素 = 底图里往上 d/缩放 个像素。
    const layout=()=>{
      const fr=frame.getBoundingClientRect(),k=fr.width/W;
      ws.forEach(w=>{
        let y=w.s.fy;
        if(avoid&&w.s.mode==='patrol'&&k>0){
          const b=avoid.getBoundingClientRect();
          if(b.height>0){y=Math.min(y,H-(fr.bottom-b.top+14)/k)}
        }
        w.fy=y;
        // 巡线的左右端：首屏（居中的可见窗口）里，两端各留 edge 个底图像素，整数步，走不出画面。
        // 窗口按 centre() 后的位置算，不跟用户横向滚动变，所以刷新后的第一屏一定看得全。
        if(w.s.mode==='patrol'&&k>0){
          // 首屏窗口 = 页面 centre() 之后看到的那一段：画面左缘（未滚动时）到居中滚动位置的距离。
          const st=frame.parentElement,cs=getComputedStyle(st).overflowX==='auto'?Math.max(0,(st.scrollWidth-st.clientWidth)/2):0;// 横屏 stage 是 clip、滚不动，窗口从 0 起；竖屏才按 centre() 的位置
          const left0=fr.left+st.scrollLeft-st.getBoundingClientRect().left;
          const edge=w.s.edge||60;
          const lo=Math.max(0,(cs-left0)/k)+edge,hi=Math.min(W,(cs-left0+st.clientWidth)/k)-edge,sp=w.s.stride*w.s.sc;
          if(w.s.from>=lo&&w.s.from+w.s.steps*sp<=hi){w.L=w.s.steps;w.from=w.s.from}// 配置路线放得下（桌面）：原样，不动
          else{
            const L=Math.max(2,Math.min(w.s.steps,Math.floor((hi-lo)/sp)));
            w.L=L;w.from=(lo+hi)/2-L*sp/2;
          }
        }
        const n=w.last||0;w.n=-1;w.set(n);
      });
    };
    if(window.ResizeObserver){new ResizeObserver(layout).observe(frame);if(avoid)new ResizeObserver(layout).observe(avoid)}else addEventListener('resize',layout);
    let t0=null,raf=0;
    const tick=now=>{
      if(t0===null)t0=now;
      ws.forEach(w=>w.set(Math.floor((now-t0)/w.s.ms)));
      raf=requestAnimationFrame(tick);
    };
    const sync=()=>{
      cancelAnimationFrame(raf);
      layer.hidden=!layer.dataset.on;
      if(reduce.matches||document.hidden||!layer.dataset.on){t0=null;ws.forEach(w=>w.set(0));return}
      raf=requestAnimationFrame(tick);
    };
    document.addEventListener('visibilitychange',sync);
    reduce.addEventListener('change',sync);
    layout();
    layer.dataset.on='1';sync();
    return {
      setOn(on){layer.dataset.on=on?'1':'';if(!on)delete layer.dataset.on;sync()},
      // 测试用：直接跳到第 n 个 tick，不用等时钟
      _seek(n){cancelAnimationFrame(raf);ws.forEach(w=>w.set(n))},
      _walkers:ws
    };
  };
})();
