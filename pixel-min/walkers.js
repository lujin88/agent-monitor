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
  window.initWalkers=function(frame,room){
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
      const w={s,el,frames,cur:0,n:-1,flip:false};
      // c = 身体中心（帧图正中）在底图里的 x。脚底 y 固定。
      w.place=(c,flip)=>{
        el.style.left=pct(c-fw/2*sc,W);
        el.style.top=pct(s.fy-footY*sc,H);
        el.style.transform=flip?'scaleX(-1)':'';
      };
      w.at=n=>{
        if(s.mode!=='patrol')return {c:s.fx,flip:false};
        const L=s.steps,m=n%(4*L*2),leg=m>=4*L?1:0,k=m%(4*L),step=Math.floor(k/4),ph=k%4;
        const d=(step*s.stride+s.offs[ph])*sc,total=L*s.stride*sc;
        return leg?{c:s.from+total-d,flip:true}:{c:s.from+d,flip:false};
      };
      w.set=n=>{
        if(n===w.n)return;w.n=n;
        const i=n%8;
        if(i!==w.cur){frames[w.cur].style.visibility='hidden';frames[i].style.visibility='visible';w.cur=i}
        const p=w.at(n);w.place(p.c,p.flip);
      };
      w.set(0);
      return w;
    });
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
    layer.dataset.on='1';sync();
    return {
      setOn(on){layer.dataset.on=on?'1':'';if(!on)delete layer.dataset.on;sync()},
      // 测试用：直接跳到第 n 个 tick，不用等时钟
      _seek(n){cancelAnimationFrame(raf);ws.forEach(w=>w.set(n))},
      _walkers:ws
    };
  };
})();
