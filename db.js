<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>JRE Production Board</title>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500;700&display=swap" rel="stylesheet">
  <script src="https://unpkg.com/react@18/umd/react.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'IBM Plex Sans','Segoe UI',system-ui,sans-serif;background:#f9fafb;color:#111827}
    input,select,textarea,button{font-family:inherit}
    ::-webkit-scrollbar{height:6px;width:6px}
    ::-webkit-scrollbar-track{background:#f1f5f9}
    ::-webkit-scrollbar-thumb{background:#cbd5e1;border-radius:3px}
  </style>
</head>
<body>
<div id="root"></div>
<script type="text/babel">
const{useState,useEffect,useMemo,useCallback,createContext,useContext}=React;

const API='';
const DIVISIONS={"Unit Masonry":{color:"#b91c1c",bg:"#fef2f2"},"EIFS/Stucco":{color:"#2563eb",bg:"#eff6ff"},"Siding & Trim":{color:"#ca8a04",bg:"#fefce8"},"Joint Sealants":{color:"#0d9488",bg:"#f0fdfa"},"Stone":{color:"#78716c",bg:"#f5f5f4"},"Comm/Res Repairs":{color:"#c026d3",bg:"#fdf4ff"},"Package Project":{color:"#ea580c",bg:"#fff7ed"}};
const STATUS_CFG={active:{label:"Active",color:"#16a34a",bg:"#f0fdf4",border:"#bbf7d0",icon:"●",order:0},pending:{label:"Pending Mob",color:"#d97706",bg:"#fffbeb",border:"#fde68a",icon:"◌",order:1},demobilizing:{label:"Demobilizing",color:"#2563eb",bg:"#eff6ff",border:"#bfdbfe",icon:"◉",order:2},delayed:{label:"Delayed",color:"#dc2626",bg:"#fef2f2",border:"#fecaca",icon:"⚠",order:3},done:{label:"Done",color:"#6b7280",bg:"#f9fafb",border:"#e5e7eb",icon:"✓",order:4}};
const BOARD_COLUMNS=[["active"],["pending"],["demobilizing"],["delayed","done"]];
const JRE_MASONRY=["K. Harper","M. Hennig","D. Johnson","J. Thomas"];

// ── Auth ──
const AuthCtx=createContext(null);
function useAuth(){return useContext(AuthCtx)}
function AuthProvider({children}){
  const[user,setUser]=useState(null);const[token,setToken]=useState(localStorage.getItem('jre_token'));
  useEffect(()=>{if(token)fetch(API+'/api/me',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():Promise.reject()).then(setUser).catch(()=>{setToken(null);localStorage.removeItem('jre_token')})},[token]);
  const login=async(u,p)=>{const r=await fetch(API+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});if(!r.ok)throw new Error('Invalid');const d=await r.json();localStorage.setItem('jre_token',d.token);setToken(d.token);setUser(d.user)};
  const logout=()=>{localStorage.removeItem('jre_token');setToken(null);setUser(null)};
  const apiFetch=useCallback(async(url,opts={})=>{const r=await fetch(API+url,{...opts,headers:{...opts.headers,Authorization:'Bearer '+token,'Content-Type':'application/json'}});if(!r.ok){const e=await r.json().catch(()=>({}));throw new Error(e.error||'Failed')}return r.json()},[token]);
  return <AuthCtx.Provider value={{user,token,login,logout,apiFetch}}>{children}</AuthCtx.Provider>;
}

// ── Helpers ──
function parseDate(s){const[y,m,d]=s.split("-").map(Number);return new Date(y,m-1,d)}
function diffDays(a,b){return Math.round((b-a)/864e5)}
function fmtD(s){return parseDate(s).toLocaleDateString("en-US",{month:"short",day:"numeric"})}
function fmtDF(s){return parseDate(s).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"})}
function today(){return new Date()}
function dateStr(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function isJobActiveOnDate(job,date){const s=parseDate(job.start_date),e=parseDate(job.end_date);return date>=s&&date<=e}
function addDays(d,n){const r=new Date(d);r.setDate(r.getDate()+n);return r}

// ── Login ──
function LoginPage(){
  const{login}=useAuth();const[u,setU]=useState('');const[p,setP]=useState('');const[err,setErr]=useState('');const[ld,setLd]=useState(false);
  const go=async()=>{setErr('');setLd(true);try{await login(u,p)}catch(e){setErr('Invalid username or password')}setLd(false)};
  return(<div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:"linear-gradient(135deg,#0f172a,#1e293b)"}}>
    <div style={{backgroundColor:"white",borderRadius:12,padding:40,width:360,boxShadow:"0 20px 60px rgba(0,0,0,0.3)"}}>
      <div style={{textAlign:"center",marginBottom:24}}><div style={{fontSize:10,fontWeight:600,letterSpacing:"0.14em",color:"#94a3b8",textTransform:"uppercase",marginBottom:4}}>James River Exteriors</div><h1 style={{fontSize:22,fontWeight:700,color:"#0f172a"}}>Production Board</h1></div>
      <div style={{display:"flex",flexDirection:"column",gap:12}}>
        <div><label style={{fontSize:11,fontWeight:600,color:"#6b7280",textTransform:"uppercase"}}>Username</label><input value={u} onChange={e=>setU(e.target.value)} onKeyDown={e=>e.key==='Enter'&&go()} style={{width:"100%",padding:"10px 12px",borderRadius:6,border:"1px solid #d1d5db",fontSize:14,marginTop:4}} autoFocus/></div>
        <div><label style={{fontSize:11,fontWeight:600,color:"#6b7280",textTransform:"uppercase"}}>Password</label><input type="password" value={p} onChange={e=>setP(e.target.value)} onKeyDown={e=>e.key==='Enter'&&go()} style={{width:"100%",padding:"10px 12px",borderRadius:6,border:"1px solid #d1d5db",fontSize:14,marginTop:4}}/></div>
        {err&&<div style={{fontSize:12,color:"#dc2626",textAlign:"center"}}>{err}</div>}
        <button onClick={go} disabled={ld} style={{padding:10,borderRadius:6,border:"none",background:"#2563eb",color:"white",fontSize:14,fontWeight:600,cursor:"pointer",marginTop:4,opacity:ld?.7:1}}>{ld?"Signing in...":"Sign In"}</button>
      </div>
    </div>
  </div>);
}

// ── CrewTag ──
function CrewTag({crew,laborType,compact}){
  if(!crew)return<span style={{color:"#d97706",fontWeight:600}}>TBD</span>;
  const isSub=!JRE_MASONRY.includes(crew);
  return(<span style={{display:"inline-flex",alignItems:"center",gap:4,flexWrap:"wrap"}}>
    <strong style={{fontSize:compact?12:undefined}}>{crew}</strong>
    {laborType&&<span style={{fontSize:8,fontWeight:700,padding:"1px 5px",borderRadius:3,backgroundColor:laborType==="JRE"?"#dcfce7":"#fce7f3",color:laborType==="JRE"?"#15803d":"#be185d"}}>{laborType==="JRE"?"IN-HOUSE":"MMA SUB"}</span>}
    {isSub&&!laborType&&<span style={{fontSize:8,fontWeight:700,padding:"1px 4px",borderRadius:3,backgroundColor:"#fef3c7",color:"#92400e"}}>SUB</span>}
  </span>);
}

// ── Edit Modal ──
function EditModal({job,refData,onSave,onDelete,onClose,isAdmin}){
  const[form,setForm]=useState({name:job.name,location:job.location||'',division:job.division,crew:job.crew||'',labor_type:job.labor_type||'',pm:job.pm,site_super:job.site_super||'',status:job.status,start_date:job.start_date,end_date:job.end_date,progress:job.progress,notes:job.notes||'',next_milestone:job.next_milestone||''});
  const[saving,setSaving]=useState(false);const[confirmDel,setConfirmDel]=useState(false);const[deleting,setDeleting]=useState(false);
  const crews=refData?.divisions?.[form.division]||[];const showLT=form.division==="Unit Masonry"&&form.crew;
  const S={inp:{width:"100%",padding:"6px 8px",borderRadius:5,border:"1px solid #d1d5db",fontSize:12},lbl:{fontSize:10,fontWeight:600,color:"#6b7280",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:2}};
  async function handleSave(){setSaving(true);try{await onSave({...form,crew:form.crew||null,labor_type:(form.division==="Unit Masonry"&&form.crew)?(form.labor_type||"JRE"):null,site_super:form.site_super||null,progress:parseInt(form.progress)||0});onClose()}catch(e){alert(e.message)}setSaving(false)}
  return(<div style={{position:"fixed",inset:0,zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={onClose}>
    <div style={{position:"fixed",inset:0,backgroundColor:"rgba(0,0,0,0.5)"}}/>
    <div onClick={e=>e.stopPropagation()} style={{position:"relative",backgroundColor:"white",borderRadius:12,padding:24,width:520,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.3)"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}><h2 style={{fontSize:18,fontWeight:700}}>Edit Job</h2><button onClick={onClose} style={{background:"none",border:"none",fontSize:20,cursor:"pointer",color:"#9ca3af"}}>×</button></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div style={{gridColumn:"1/3"}}><div style={S.lbl}>Job Name</div><input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} style={S.inp}/></div>
        <div><div style={S.lbl}>Location</div><input value={form.location} onChange={e=>setForm({...form,location:e.target.value})} style={S.inp}/></div>
        <div><div style={S.lbl}>Job Type</div><select value={form.division} onChange={e=>setForm({...form,division:e.target.value,crew:"",labor_type:""})} style={S.inp}>{Object.keys(DIVISIONS).map(d=><option key={d}>{d}</option>)}</select></div>
        <div><div style={S.lbl}>PM</div><select value={form.pm} onChange={e=>setForm({...form,pm:e.target.value})} style={S.inp}>{(refData?.pms||[]).map(p=><option key={p}>{p}</option>)}</select></div>
        <div><div style={S.lbl}>Site Super</div><input value={form.site_super} onChange={e=>setForm({...form,site_super:e.target.value})} style={S.inp} placeholder="e.g. R. Dawson"/></div>
        <div><div style={S.lbl}>Crew</div><select value={form.crew} onChange={e=>setForm({...form,crew:e.target.value,labor_type:(form.division==="Unit Masonry"&&e.target.value)?"JRE":""})} style={S.inp}><option value="">Unassigned</option>{crews.map(c=><option key={c}>{c}</option>)}</select></div>
        {showLT&&<div><div style={S.lbl}>Labor Type</div><select value={form.labor_type} onChange={e=>setForm({...form,labor_type:e.target.value})} style={S.inp}><option value="JRE">JRE (In-House)</option><option value="MMA">MMA (Sub)</option></select></div>}
        <div><div style={S.lbl}>Status</div><select value={form.status} onChange={e=>setForm({...form,status:e.target.value})} style={S.inp}>{Object.entries(STATUS_CFG).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></div>
        <div><div style={S.lbl}>Start Date</div><input type="date" value={form.start_date} onChange={e=>setForm({...form,start_date:e.target.value})} style={S.inp}/></div>
        <div><div style={S.lbl}>End Date</div><input type="date" value={form.end_date} onChange={e=>setForm({...form,end_date:e.target.value})} style={S.inp}/></div>
        <div><div style={S.lbl}>Progress %</div><input type="number" min="0" max="100" value={form.progress} onChange={e=>setForm({...form,progress:e.target.value})} style={S.inp}/></div>
        <div style={{gridColumn:"1/3"}}><div style={S.lbl}>Next Milestone</div><input value={form.next_milestone} onChange={e=>setForm({...form,next_milestone:e.target.value})} style={S.inp}/></div>
        <div style={{gridColumn:"1/3"}}><div style={S.lbl}>Notes</div><textarea value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})} rows={3} style={{...S.inp,resize:"vertical"}}/></div>
      </div>
      <div style={{display:"flex",justifyContent:"space-between",gap:8,marginTop:16}}>
        <div>
          {isAdmin&&!confirmDel&&<button onClick={()=>setConfirmDel(true)} style={{padding:"8px 14px",borderRadius:6,border:"1px solid #fecaca",background:"#fef2f2",color:"#dc2626",fontSize:12,fontWeight:600,cursor:"pointer"}}>Delete Job</button>}
          {isAdmin&&confirmDel&&<div style={{display:"flex",alignItems:"center",gap:6}}>
            <span style={{fontSize:12,color:"#dc2626",fontWeight:600}}>Are you sure?</span>
            <button onClick={async()=>{setDeleting(true);try{await onDelete(job.id);onClose()}catch(e){alert(e.message)}setDeleting(false)}} disabled={deleting} style={{padding:"6px 12px",borderRadius:5,border:"none",background:"#dc2626",color:"white",fontSize:11,fontWeight:600,cursor:"pointer",opacity:deleting?.7:1}}>{deleting?"Deleting...":"Yes, Delete"}</button>
            <button onClick={()=>setConfirmDel(false)} style={{padding:"6px 12px",borderRadius:5,border:"1px solid #d1d5db",background:"white",fontSize:11,fontWeight:600,cursor:"pointer"}}>No</button>
          </div>}
        </div>
        <div style={{display:"flex",gap:8}}>
          <button onClick={onClose} style={{padding:"8px 16px",borderRadius:6,border:"1px solid #d1d5db",background:"white",fontSize:12,fontWeight:600,cursor:"pointer"}}>Cancel</button>
          <button onClick={handleSave} disabled={saving} style={{padding:"8px 20px",borderRadius:6,border:"none",background:"#2563eb",color:"white",fontSize:12,fontWeight:600,cursor:"pointer",opacity:saving?.7:1}}>{saving?"Saving...":"Save Changes"}</button>
        </div>
      </div>
    </div>
  </div>);
}

// ── Scope Card (mini card for package project scopes) ──
function ScopeCard({scope,onEdit,canEdit}){
  const d=DIVISIONS[scope.division]||{color:"#6b7280",bg:"#f9fafb"};
  const sc=STATUS_CFG[scope.status]||{color:"#6b7280"};
  return(<div style={{padding:"8px 10px",borderRadius:6,border:`1px solid ${d.color}22`,borderLeft:`3px solid ${d.color}`,backgroundColor:"white",marginBottom:4}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
      <span style={{fontSize:10,fontWeight:700,color:d.color,textTransform:"uppercase"}}>{scope.division}</span>
      <span style={{display:"flex",alignItems:"center",gap:3}}><span style={{width:6,height:6,borderRadius:"50%",backgroundColor:sc.color}}/><span style={{fontSize:10,fontWeight:600,color:sc.color}}>{STATUS_CFG[scope.status]?.label}</span></span>
    </div>
    <div style={{display:"flex",gap:8,fontSize:10,color:"#6b7280",flexWrap:"wrap",marginBottom:3}}>
      <span>Crew: <strong style={{color:"#374151"}}><CrewTag crew={scope.crew} laborType={scope.labor_type} compact/></strong></span>
      <span>PM: <strong style={{color:"#374151"}}>{scope.pm}</strong></span>
      <span>Super: <strong style={{color:"#374151"}}>{scope.site_super||"TBD"}</strong></span>
    </div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <span style={{fontSize:10,color:"#9ca3af"}}>{fmtD(scope.start_date)} – {fmtD(scope.end_date)}</span>
      {scope.status!=="pending"&&<span style={{fontSize:10,fontWeight:700,color:d.color,fontFamily:"'IBM Plex Mono',monospace"}}>{scope.progress}%</span>}
      {canEdit&&<button onClick={e=>{e.stopPropagation();onEdit(scope)}} style={{fontSize:10,padding:"2px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",color:"#6b7280"}}>Edit</button>}
    </div>
    {scope.next_milestone&&<div style={{fontSize:10,color:"#d97706",marginTop:3}}>→ {scope.next_milestone}</div>}
  </div>);
}

// ── Job Card ──
function JobCard({job,expanded,onToggle,onEdit,onAddScope,canEdit,refData}){
  const d=DIVISIONS[job.division]||{color:"#6b7280",bg:"#f9fafb"};
  const now=today();
  const dl=job.status==="pending"?diffDays(now,parseDate(job.start_date)):diffDays(now,parseDate(job.end_date));
  const dur=diffDays(parseDate(job.start_date),parseDate(job.end_date));
  const isPkg=job.division==="Package Project";
  const scopes=job.scopes||[];

  return(<div style={{backgroundColor:"white",borderRadius:10,overflow:"hidden",cursor:"pointer",transition:"all 0.2s",boxShadow:expanded?"0 4px 20px rgba(0,0,0,0.1)":"0 1px 3px rgba(0,0,0,0.06)",border:`1px solid ${expanded?d.color+"44":"#e5e7eb"}`}}>
    <div style={{height:3,backgroundColor:d.color}}/>
    <div style={{padding:"12px 14px"}} onClick={onToggle}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
        <span style={{fontSize:9,fontWeight:700,padding:"2px 7px",borderRadius:4,backgroundColor:d.bg,color:d.color,textTransform:"uppercase",letterSpacing:"0.06em"}}>{job.division}</span>
        <span style={{fontSize:10,fontWeight:700,fontFamily:"'IBM Plex Mono',monospace",color:dl<14&&job.status!=="pending"?"#dc2626":"#6b7280"}}>{job.status==="pending"?`${dl}d to mob`:`${dl}d left`}</span>
      </div>
      <div style={{fontSize:14,fontWeight:700,color:"#111827",lineHeight:1.3,marginBottom:2}}>{job.name}</div>
      <div style={{fontSize:11,color:"#9ca3af",marginBottom:8}}>{job.location}</div>
      {job.status!=="pending"&&!isPkg&&(
        <div style={{marginBottom:8}}>
          <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}>
            <span style={{fontSize:10,color:"#6b7280"}}>{fmtD(job.start_date)} – {fmtD(job.end_date)}</span>
            <span style={{fontSize:11,fontWeight:700,color:d.color,fontFamily:"'IBM Plex Mono',monospace"}}>{job.progress}%</span>
          </div>
          <div style={{height:5,borderRadius:3,backgroundColor:"#f3f4f6",overflow:"hidden"}}><div style={{height:"100%",borderRadius:3,width:`${job.progress}%`,backgroundColor:d.color,transition:"width 0.4s"}}/></div>
        </div>
      )}
      {/* Package: show scope count */}
      {isPkg&&scopes.length>0&&(
        <div style={{fontSize:11,color:"#ea580c",fontWeight:600,marginBottom:6}}>{scopes.length} trade scope{scopes.length!==1?"s":""}</div>
      )}
      <div style={{display:"flex",gap:10,marginBottom:6,fontSize:11,color:"#374151",flexWrap:"wrap"}}>
        {!isPkg&&<span><span style={{color:"#9ca3af"}}>Crew </span><CrewTag crew={job.crew} laborType={job.labor_type}/></span>}
        <span><span style={{color:"#9ca3af"}}>PM </span><strong>{job.pm}</strong></span>
        <span><span style={{color:"#9ca3af"}}>Super </span><strong>{job.site_super||"TBD"}</strong></span>
      </div>
      {job.next_milestone&&!isPkg&&(
        <div style={{fontSize:11,padding:"5px 8px",borderRadius:5,backgroundColor:"#fafafa",border:"1px solid #f0f0f0",color:"#4b5563",display:"flex",alignItems:"center",gap:4}}>
          <span style={{color:"#d97706",fontSize:12}}>→</span>{job.next_milestone}
        </div>
      )}
      {/* Expanded */}
      {expanded&&(
        <div style={{marginTop:10,paddingTop:10,borderTop:"1px solid #f3f4f6"}}>
          {!isPkg&&(
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,fontSize:12,marginBottom:8}}>
              <div><span style={{color:"#9ca3af"}}>Start: </span><strong>{fmtDF(job.start_date)}</strong></div>
              <div><span style={{color:"#9ca3af"}}>End: </span><strong>{fmtDF(job.end_date)}</strong></div>
              <div><span style={{color:"#9ca3af"}}>Duration: </span><strong>{dur} days</strong></div>
              <div><span style={{color:"#9ca3af"}}>Updated: </span><strong>{job.updated_at?new Date(job.updated_at).toLocaleDateString():'—'}</strong></div>
            </div>
          )}
          {job.notes&&<div style={{fontSize:12,color:"#6b7280",fontStyle:"italic",marginBottom:8}}>{job.notes}</div>}
          {/* Package scopes */}
          {isPkg&&scopes.length>0&&(
            <div style={{marginBottom:8}}>
              <div style={{fontSize:11,fontWeight:700,color:"#6b7280",textTransform:"uppercase",marginBottom:6}}>Trade Scopes</div>
              {scopes.map(s=><ScopeCard key={s.id} scope={s} onEdit={onEdit} canEdit={canEdit}/>)}
            </div>
          )}
          <div style={{display:"flex",gap:6}}>
            {canEdit&&<button onClick={e=>{e.stopPropagation();onEdit(job)}} style={{padding:"6px 14px",borderRadius:5,border:"1px solid #2563eb",background:"#eff6ff",color:"#2563eb",fontSize:11,fontWeight:600,cursor:"pointer"}}>Edit Job</button>}
            {canEdit&&isPkg&&<button onClick={e=>{e.stopPropagation();onAddScope(job)}} style={{padding:"6px 14px",borderRadius:5,border:"1px solid #ea580c",background:"#fff7ed",color:"#ea580c",fontSize:11,fontWeight:600,cursor:"pointer"}}>+ Add Scope</button>}
          </div>
        </div>
      )}
    </div>
  </div>);
}

// ── Add Scope Modal ──
function AddScopeModal({parentJob,refData,onSave,onClose}){
  const scopeDivs=refData?.scope_divisions||[];
  const[form,setForm]=useState({division:scopeDivs[0]||"Unit Masonry",crew:"",labor_type:"",pm:parentJob.pm,site_super:"",status:"pending",start_date:"",end_date:"",notes:"",next_milestone:""});
  const[saving,setSaving]=useState(false);
  const crews=refData?.divisions?.[form.division]||[];
  const S={inp:{width:"100%",padding:"6px 8px",borderRadius:5,border:"1px solid #d1d5db",fontSize:12},lbl:{fontSize:10,fontWeight:600,color:"#6b7280",textTransform:"uppercase",marginBottom:2}};
  async function go(){if(!form.start_date||!form.end_date)return;setSaving(true);try{await onSave({name:`${parentJob.name} — ${form.division}`,location:parentJob.location,division:form.division,crew:form.crew||null,labor_type:(form.division==="Unit Masonry"&&form.crew)?(form.labor_type||"JRE"):null,pm:form.pm,site_super:form.site_super||null,status:form.status,start_date:form.start_date,end_date:form.end_date,progress:0,notes:form.notes||null,next_milestone:form.next_milestone||null,parent_id:parentJob.id});onClose()}catch(e){alert(e.message)}setSaving(false)}
  return(<div style={{position:"fixed",inset:0,zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={onClose}>
    <div style={{position:"fixed",inset:0,backgroundColor:"rgba(0,0,0,0.5)"}}/>
    <div onClick={e=>e.stopPropagation()} style={{position:"relative",backgroundColor:"white",borderRadius:12,padding:24,width:480,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.3)"}}>
      <h2 style={{fontSize:16,fontWeight:700,marginBottom:4}}>Add Scope to {parentJob.name}</h2>
      <p style={{fontSize:12,color:"#6b7280",marginBottom:16}}>Each scope tracks a trade independently with its own crew, PM, dates, and progress.</p>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div><div style={S.lbl}>Trade</div><select value={form.division} onChange={e=>setForm({...form,division:e.target.value,crew:""})} style={S.inp}>{scopeDivs.map(d=><option key={d}>{d}</option>)}</select></div>
        <div><div style={S.lbl}>PM</div><select value={form.pm} onChange={e=>setForm({...form,pm:e.target.value})} style={S.inp}>{(refData?.pms||[]).map(p=><option key={p}>{p}</option>)}</select></div>
        <div><div style={S.lbl}>Site Super</div><input value={form.site_super} onChange={e=>setForm({...form,site_super:e.target.value})} style={S.inp} placeholder="e.g. R. Dawson"/></div>
        <div><div style={S.lbl}>Crew</div><select value={form.crew} onChange={e=>setForm({...form,crew:e.target.value,labor_type:(form.division==="Unit Masonry"&&e.target.value)?"JRE":""})} style={S.inp}><option value="">Unassigned</option>{crews.map(c=><option key={c}>{c}</option>)}</select></div>
        {(form.division==="Unit Masonry"&&form.crew)&&<div><div style={S.lbl}>Labor Type</div><select value={form.labor_type} onChange={e=>setForm({...form,labor_type:e.target.value})} style={S.inp}><option value="JRE">JRE (In-House)</option><option value="MMA">MMA (Sub)</option></select></div>}
        <div><div style={S.lbl}>Status</div><select value={form.status} onChange={e=>setForm({...form,status:e.target.value})} style={S.inp}>{Object.entries(STATUS_CFG).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></div>
        <div><div style={S.lbl}>Start</div><input type="date" value={form.start_date} onChange={e=>setForm({...form,start_date:e.target.value})} style={S.inp}/></div>
        <div><div style={S.lbl}>End</div><input type="date" value={form.end_date} onChange={e=>setForm({...form,end_date:e.target.value})} style={S.inp}/></div>
        <div style={{gridColumn:"1/3"}}><div style={S.lbl}>Next Milestone</div><input value={form.next_milestone} onChange={e=>setForm({...form,next_milestone:e.target.value})} style={S.inp}/></div>
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:16}}>
        <button onClick={onClose} style={{padding:"8px 16px",borderRadius:6,border:"1px solid #d1d5db",background:"white",fontSize:12,fontWeight:600,cursor:"pointer"}}>Cancel</button>
        <button onClick={go} disabled={saving} style={{padding:"8px 20px",borderRadius:6,border:"none",background:"#ea580c",color:"white",fontSize:12,fontWeight:600,cursor:"pointer",opacity:saving?.7:1}}>{saving?"Adding...":"Add Scope"}</button>
      </div>
    </div>
  </div>);
}

// ── Calendar Views ──
function CalendarView({jobs,calMode,setCalMode}){
  const[monthDate,setMonthDate]=useState(new Date(today().getFullYear(),today().getMonth(),1));
  const[weekStart,setWeekStart]=useState(()=>{const d=today();const day=d.getDay();return addDays(d,day===0?-6:1-day)});

  // Flatten: include scopes from package projects
  const allJobs=useMemo(()=>{
    const flat=[];
    jobs.forEach(j=>{
      if(j.division==="Package Project"&&j.scopes?.length){
        j.scopes.forEach(s=>flat.push(s));
      } else if(j.division!=="Package Project"){
        flat.push(j);
      }
    });
    return flat;
  },[jobs]);

  const now=today();
  const nowStr=dateStr(now);

  // Month view
  const monthDays=useMemo(()=>{
    const y=monthDate.getFullYear(),m=monthDate.getMonth();
    const first=new Date(y,m,1);const last=new Date(y,m+1,0);
    const startDay=first.getDay()||7; // Mon=1
    const days=[];
    for(let i=1-startDay+1;i<=last.getDate()+(7-(last.getDay()||7));i++){
      days.push(new Date(y,m,i));
    }
    return days;
  },[monthDate]);

  const monthLabel=monthDate.toLocaleDateString("en-US",{month:"long",year:"numeric"});
  const weekLabel=`${weekStart.toLocaleDateString("en-US",{month:"short",day:"numeric"})} – ${addDays(weekStart,6).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"})}`;

  function jobsOnDate(date){return allJobs.filter(j=>isJobActiveOnDate(j,date))}

  const weekDays=useMemo(()=>{
    const d=[];for(let i=0;i<7;i++)d.push(addDays(weekStart,i));return d;
  },[weekStart]);

  return(<div>
    {/* Calendar controls */}
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12}}>
      <button onClick={()=>setCalMode("month")} style={{padding:"4px 10px",borderRadius:5,border:calMode==="month"?"1px solid #2563eb":"1px solid #d1d5db",background:calMode==="month"?"#eff6ff":"white",color:calMode==="month"?"#2563eb":"#374151",fontSize:11,fontWeight:600,cursor:"pointer"}}>Month</button>
      <button onClick={()=>setCalMode("week")} style={{padding:"4px 10px",borderRadius:5,border:calMode==="week"?"1px solid #2563eb":"1px solid #d1d5db",background:calMode==="week"?"#eff6ff":"white",color:calMode==="week"?"#2563eb":"#374151",fontSize:11,fontWeight:600,cursor:"pointer"}}>Week</button>
      <div style={{width:1,height:20,backgroundColor:"#e5e7eb"}}/>
      {calMode==="month"?(<>
        <button onClick={()=>setMonthDate(new Date(monthDate.getFullYear(),monthDate.getMonth()-1,1))} style={{padding:"4px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",fontSize:12}}>←</button>
        <span style={{fontSize:14,fontWeight:700,minWidth:160,textAlign:"center"}}>{monthLabel}</span>
        <button onClick={()=>setMonthDate(new Date(monthDate.getFullYear(),monthDate.getMonth()+1,1))} style={{padding:"4px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",fontSize:12}}>→</button>
        <button onClick={()=>setMonthDate(new Date(today().getFullYear(),today().getMonth(),1))} style={{padding:"4px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",fontSize:11,fontWeight:600,color:"#6b7280"}}>Today</button>
      </>):(<>
        <button onClick={()=>setWeekStart(addDays(weekStart,-7))} style={{padding:"4px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",fontSize:12}}>←</button>
        <span style={{fontSize:14,fontWeight:700,minWidth:200,textAlign:"center"}}>{weekLabel}</span>
        <button onClick={()=>setWeekStart(addDays(weekStart,7))} style={{padding:"4px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",fontSize:12}}>→</button>
        <button onClick={()=>{const d=today();const day=d.getDay();setWeekStart(addDays(d,day===0?-6:1-day))}} style={{padding:"4px 8px",borderRadius:4,border:"1px solid #d1d5db",background:"white",cursor:"pointer",fontSize:11,fontWeight:600,color:"#6b7280"}}>This Week</button>
      </>)}
    </div>

    {/* MONTH VIEW */}
    {calMode==="month"&&(
      <div style={{backgroundColor:"white",borderRadius:10,border:"1px solid #e5e7eb",overflow:"hidden"}}>
        <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)"}}>
          {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(d=>(
            <div key={d} style={{padding:"8px 4px",textAlign:"center",fontSize:10,fontWeight:700,color:"#6b7280",textTransform:"uppercase",borderBottom:"1px solid #e5e7eb",backgroundColor:"#f9fafb"}}>{d}</div>
          ))}
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)"}}>
          {monthDays.map((date,i)=>{
            const isCurrentMonth=date.getMonth()===monthDate.getMonth();
            const isToday=dateStr(date)===nowStr;
            const active=jobsOnDate(date);
            return(<div key={i} style={{minHeight:80,padding:4,borderRight:i%7<6?"1px solid #f3f4f6":"none",borderBottom:"1px solid #f3f4f6",backgroundColor:isToday?"#eff6ff":isCurrentMonth?"white":"#fafbfc",opacity:isCurrentMonth?1:0.4}}>
              <div style={{fontSize:11,fontWeight:isToday?700:500,color:isToday?"#2563eb":"#374151",marginBottom:3}}>{date.getDate()}</div>
              <div style={{display:"flex",flexDirection:"column",gap:1}}>
                {active.slice(0,4).map(j=>{
                  const d=DIVISIONS[j.division]||{color:"#6b7280",bg:"#f9fafb"};
                  return(<div key={j.id} style={{fontSize:8,padding:"1px 4px",borderRadius:2,backgroundColor:d.bg,color:d.color,fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}} title={`${j.name} — ${j.crew||'TBD'}`}>
                    {j.name.length>18?j.name.slice(0,16)+'…':j.name}
                  </div>);
                })}
                {active.length>4&&<div style={{fontSize:8,color:"#9ca3af",fontWeight:600}}>+{active.length-4} more</div>}
              </div>
            </div>);
          })}
        </div>
      </div>
    )}

    {/* WEEK VIEW */}
    {calMode==="week"&&(
      <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:8}}>
        {weekDays.map((date,i)=>{
          const isToday=dateStr(date)===nowStr;
          const active=jobsOnDate(date);
          const dayLabel=date.toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"});
          return(<div key={i} style={{backgroundColor:isToday?"#eff6ff":"white",borderRadius:8,border:`1px solid ${isToday?"#bfdbfe":"#e5e7eb"}`,overflow:"hidden"}}>
            <div style={{padding:"8px 8px 6px",borderBottom:"1px solid #f3f4f6",backgroundColor:isToday?"#dbeafe":"#f9fafb"}}>
              <div style={{fontSize:11,fontWeight:700,color:isToday?"#2563eb":"#374151"}}>{dayLabel}</div>
              <div style={{fontSize:10,color:"#9ca3af"}}>{active.length} job{active.length!==1?"s":""}</div>
            </div>
            <div style={{padding:6,display:"flex",flexDirection:"column",gap:4,maxHeight:400,overflowY:"auto"}}>
              {active.map(j=>{
                const d=DIVISIONS[j.division]||{color:"#6b7280",bg:"#f9fafb"};
                const sc=STATUS_CFG[j.status]||{color:"#6b7280"};
                return(<div key={j.id} style={{padding:"6px 8px",borderRadius:5,borderLeft:`3px solid ${d.color}`,backgroundColor:d.bg,fontSize:10}}>
                  <div style={{fontWeight:700,color:"#111827",marginBottom:2}}>{j.name}</div>
                  <div style={{color:"#6b7280"}}>
                    <span><CrewTag crew={j.crew} laborType={j.labor_type} compact/></span>
                    {j.site_super&&<span style={{marginLeft:6}}>Super: {j.site_super}</span>}
                  </div>
                  <div style={{display:"flex",justifyContent:"space-between",marginTop:2}}>
                    <span style={{color:sc.color,fontWeight:600}}>{STATUS_CFG[j.status]?.label}</span>
                    {j.status!=="pending"&&<span style={{fontWeight:700,color:d.color}}>{j.progress}%</span>}
                  </div>
                </div>);
              })}
              {!active.length&&<div style={{padding:12,textAlign:"center",fontSize:11,color:"#d1d5db",fontStyle:"italic"}}>No jobs</div>}
            </div>
          </div>);
        })}
      </div>
    )}
  </div>);
}

// ── Inbox View ──
function InboxView({apiFetch,user,refreshJobs}){
  const[suggestions,setSuggestions]=useState([]);const[emails,setEmails]=useState([]);
  const[loading,setLoading]=useState(true);const[showManual,setShowManual]=useState(false);
  const[manualText,setManualText]=useState('');const[manualSubject,setManualSubject]=useState('');
  const[manualSender,setManualSender]=useState('');const[submitting,setSubmitting]=useState(false);
  const[tab,setTab]=useState('pending');

  async function load(){setLoading(true);try{const[s,e]=await Promise.all([apiFetch('/api/inbox/suggestions?status='+(tab==='pending'?'pending':'all')),apiFetch('/api/inbox')]);setSuggestions(s);setEmails(e)}catch(e){console.error(e)}setLoading(false)}
  useEffect(()=>{load()},[tab]);

  async function approve(id){try{await apiFetch(`/api/inbox/suggestions/${id}/approve`,{method:'POST'});load();refreshJobs()}catch(e){alert(e.message)}}
  async function reject(id){try{await apiFetch(`/api/inbox/suggestions/${id}/reject`,{method:'POST'});load()}catch(e){alert(e.message)}}
  async function submitManual(){if(!manualText.trim())return;setSubmitting(true);try{await apiFetch('/api/inbox/manual',{method:'POST',body:JSON.stringify({sender:manualSender||'Manual',subject:manualSubject||'Pasted update',body_text:manualText})});setManualText('');setManualSubject('');setManualSender('');setShowManual(false);load()}catch(e){alert(e.message)}setSubmitting(false)}

  const pendingCount=suggestions.filter(s=>s.status==='pending').length;
  const S={card:{backgroundColor:"white",borderRadius:8,border:"1px solid #e5e7eb",overflow:"hidden",marginBottom:8}};

  return(<div>
    <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16,flexWrap:"wrap"}}>
      <h2 style={{fontSize:18,fontWeight:700}}>Inbox</h2>
      {pendingCount>0&&<span style={{fontSize:12,fontWeight:700,padding:"2px 8px",borderRadius:10,backgroundColor:"#fef2f2",color:"#dc2626"}}>{pendingCount} pending</span>}
      <div style={{display:"flex",gap:4}}>
        <button onClick={()=>setTab('pending')} style={{padding:"4px 10px",borderRadius:5,border:tab==='pending'?"1px solid #2563eb":"1px solid #d1d5db",background:tab==='pending'?"#eff6ff":"white",color:tab==='pending'?"#2563eb":"#374151",fontSize:11,fontWeight:600,cursor:"pointer"}}>Pending</button>
        <button onClick={()=>setTab('all')} style={{padding:"4px 10px",borderRadius:5,border:tab==='all'?"1px solid #2563eb":"1px solid #d1d5db",background:tab==='all'?"#eff6ff":"white",color:tab==='all'?"#2563eb":"#374151",fontSize:11,fontWeight:600,cursor:"pointer"}}>All</button>
      </div>
      <div style={{flex:1}}/>
      <button onClick={()=>setShowManual(!showManual)} style={{padding:"6px 14px",borderRadius:6,border:"none",background:showManual?"#6b7280":"#2563eb",color:"white",fontSize:12,fontWeight:600,cursor:"pointer"}}>{showManual?"Cancel":"Paste Email"}</button>
      <button onClick={load} style={{padding:"6px 12px",borderRadius:6,border:"1px solid #d1d5db",background:"white",fontSize:12,fontWeight:600,cursor:"pointer",color:"#374151"}}>↻</button>
    </div>

    {/* Manual paste form */}
    {showManual&&<div style={{backgroundColor:"#f0f9ff",borderRadius:8,padding:16,marginBottom:16,border:"1px solid #bae6fd"}}>
      <div style={{fontSize:13,fontWeight:700,marginBottom:8}}>Paste a GC email or meeting minutes</div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:8}}>
        <div><label style={{fontSize:10,fontWeight:600,color:"#6b7280",textTransform:"uppercase"}}>From (GC Name)</label><input value={manualSender} onChange={e=>setManualSender(e.target.value)} style={{width:"100%",padding:"6px 8px",borderRadius:5,border:"1px solid #d1d5db",fontSize:12,marginTop:2}} placeholder="e.g. Henderson Inc"/></div>
        <div><label style={{fontSize:10,fontWeight:600,color:"#6b7280",textTransform:"uppercase"}}>Subject</label><input value={manualSubject} onChange={e=>setManualSubject(e.target.value)} style={{width:"100%",padding:"6px 8px",borderRadius:5,border:"1px solid #d1d5db",fontSize:12,marginTop:2}} placeholder="e.g. CBH Trade Meeting 2/17"/></div>
      </div>
      <textarea value={manualText} onChange={e=>setManualText(e.target.value)} rows={8} style={{width:"100%",padding:8,borderRadius:5,border:"1px solid #d1d5db",fontSize:12,resize:"vertical",marginBottom:8}} placeholder="Paste the full email text or meeting minutes here..."/>
      <button onClick={submitManual} disabled={submitting} style={{padding:"8px 20px",borderRadius:6,border:"none",background:"#16a34a",color:"white",fontSize:12,fontWeight:600,cursor:"pointer",opacity:submitting?.7:1}}>{submitting?"Parsing...":"Submit & Parse"}</button>
    </div>}

    {loading?<div style={{padding:40,textAlign:"center",color:"#9ca3af"}}>Loading...</div>:(
      suggestions.length===0?<div style={{padding:40,textAlign:"center"}}>
        <div style={{fontSize:14,color:"#9ca3af",marginBottom:8}}>{tab==='pending'?"No pending suggestions":"No suggestions yet"}</div>
        <div style={{fontSize:12,color:"#d1d5db"}}>Forward GC emails to your inbound address, or use "Paste Email" above.</div>
      </div>:(
        <div>
          {suggestions.map(s=>{
            const isPending=s.status==='pending';
            const bgColor=s.status==='approved'?"#f0fdf4":s.status==='rejected'?"#fef2f2":"white";
            return(<div key={s.id} style={{...S.card,backgroundColor:bgColor}}>
              <div style={{padding:"12px 16px"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:6,flexWrap:"wrap",gap:6}}>
                  <div>
                    <div style={{fontSize:14,fontWeight:700,color:"#111827"}}>{s.job_name}</div>
                    <div style={{fontSize:11,color:"#9ca3af"}}>From: {s.email_sender} · {s.email_subject}</div>
                  </div>
                  <div style={{display:"flex",alignItems:"center",gap:4}}>
                    {!isPending&&<span style={{fontSize:10,fontWeight:600,padding:"2px 8px",borderRadius:4,backgroundColor:s.status==='approved'?"#dcfce7":"#fecaca",color:s.status==='approved'?"#15803d":"#dc2626",textTransform:"uppercase"}}>{s.status}</span>}
                  </div>
                </div>
                <div style={{display:"flex",gap:16,fontSize:12,marginBottom:6,flexWrap:"wrap"}}>
                  <div><span style={{color:"#9ca3af"}}>Field: </span><strong style={{textTransform:"capitalize"}}>{s.field_name.replace(/_/g,' ')}</strong></div>
                  <div><span style={{color:"#9ca3af"}}>Current: </span><strong>{s.current_value||"—"}</strong></div>
                  <div><span style={{color:"#16a34a"}}>→ </span><strong style={{color:"#16a34a"}}>{s.suggested_value}</strong></div>
                </div>
                {s.reason&&<div style={{fontSize:11,color:"#6b7280",fontStyle:"italic",marginBottom:8}}>{s.reason}</div>}
                {isPending&&<div style={{display:"flex",gap:6}}>
                  <button onClick={()=>approve(s.id)} style={{padding:"5px 14px",borderRadius:5,border:"none",background:"#16a34a",color:"white",fontSize:11,fontWeight:600,cursor:"pointer"}}>Approve</button>
                  <button onClick={()=>reject(s.id)} style={{padding:"5px 14px",borderRadius:5,border:"1px solid #fecaca",background:"#fef2f2",color:"#dc2626",fontSize:11,fontWeight:600,cursor:"pointer"}}>Reject</button>
                </div>}
              </div>
            </div>);
          })}
        </div>
      )
    )}

    {/* Recent emails */}
    {emails.length>0&&<div style={{marginTop:24}}>
      <h3 style={{fontSize:14,fontWeight:700,color:"#6b7280",marginBottom:8}}>Recent Emails</h3>
      {emails.slice(0,10).map(e=>(
        <div key={e.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 12px",borderRadius:6,backgroundColor:"white",border:"1px solid #f3f4f6",marginBottom:4,fontSize:12}}>
          <div>
            <span style={{fontWeight:600}}>{e.subject}</span>
            <span style={{color:"#9ca3af",marginLeft:8}}>from {e.sender}</span>
          </div>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            <span style={{fontSize:10,padding:"2px 6px",borderRadius:3,
              backgroundColor:e.status==='parsed'?"#dcfce7":e.status==='parse_error'?"#fecaca":e.status==='parsed_empty'?"#fef3c7":"#f3f4f6",
              color:e.status==='parsed'?"#15803d":e.status==='parse_error'?"#dc2626":e.status==='parsed_empty'?"#92400e":"#6b7280",
              fontWeight:600}}>{e.status}</span>
            <span style={{fontSize:10,color:"#9ca3af"}}>{new Date(e.received_at).toLocaleDateString()}</span>
          </div>
        </div>
      ))}
    </div>}
  </div>);
}

// ═══════════════════════════════════════════
// MAIN DASHBOARD
// ═══════════════════════════════════════════
function Dashboard(){
  const{user,logout,apiFetch}=useAuth();
  const[jobs,setJobs]=useState([]);const[refData,setRefData]=useState(null);
  const[view,setView]=useState("board");const[calMode,setCalMode]=useState("month");
  const[fDiv,setFDiv]=useState("All");const[fPM,setFPM]=useState("All");const[fCrew,setFCrew]=useState("All");
  const[expId,setExpId]=useState(null);const[editJob,setEditJob]=useState(null);
  const[scopeParent,setScopeParent]=useState(null);
  const[showAdd,setShowAdd]=useState(false);const[loading,setLoading]=useState(true);

  const emptyJob={name:"",location:"",division:"Unit Masonry",crew:"",labor_type:"",pm:user?.display_name||"Gladwell",site_super:"",status:"pending",start_date:"",end_date:"",notes:"",next_milestone:""};
  const[nj,setNj]=useState(emptyJob);

  useEffect(()=>{Promise.all([apiFetch('/api/jobs'),apiFetch('/api/reference')]).then(([j,r])=>{setJobs(j);setRefData(r);setLoading(false)}).catch(e=>{console.error(e);setLoading(false)})},[apiFetch]);
  const refreshJobs=useCallback(async()=>{setJobs(await apiFetch('/api/jobs'))},[apiFetch]);

  const crewNames=useMemo(()=>[...new Set(jobs.filter(j=>j.crew).map(j=>j.crew))].sort(),[jobs]);
  const filtered=useMemo(()=>jobs.filter(j=>{
    if(fDiv!=="All"&&j.division!==fDiv)return false;
    if(fPM!=="All"&&j.pm!==fPM)return false;
    if(fCrew!=="All"&&j.crew!==fCrew)return false;
    return true;
  }),[jobs,fDiv,fPM,fCrew]);

  const byStatus=useMemo(()=>{const g={};Object.keys(STATUS_CFG).forEach(s=>g[s]=[]);filtered.forEach(j=>g[j.status]?.push(j));return g},[filtered]);
  const byCrew=useMemo(()=>{const g={};filtered.forEach(j=>{const k=j.crew||"Unassigned";(g[k]=g[k]||[]).push(j)});return g},[filtered]);
  const byDiv=useMemo(()=>{const g={};filtered.forEach(j=>(g[j.division]=g[j.division]||[]).push(j));return g},[filtered]);

  function canEditJob(j){return user?.role==='admin'||j.pm===user?.display_name}

  async function handleAdd(){
    if(!nj.name||!nj.start_date||!nj.end_date)return;
    try{await apiFetch('/api/jobs',{method:'POST',body:JSON.stringify({...nj,crew:nj.crew||null,labor_type:(nj.division==="Unit Masonry"&&nj.crew)?(nj.labor_type||"JRE"):null,site_super:nj.site_super||null,progress:0})});setNj(emptyJob);setShowAdd(false);refreshJobs()}catch(e){alert(e.message)}
  }
  async function handleSaveEdit(data){await apiFetch(`/api/jobs/${editJob.id}`,{method:'PUT',body:JSON.stringify(data)});refreshJobs()}
  async function handleDeleteJob(id){await apiFetch(`/api/jobs/${id}`,{method:'DELETE'});refreshJobs()}
  async function handleAddScope(data){await apiFetch('/api/jobs',{method:'POST',body:JSON.stringify(data)});refreshJobs()}

  const addCrews=refData?.divisions?.[nj.division]||[];
  const showLT=nj.division==="Unit Masonry"&&nj.crew;
  const S={inp:{padding:"6px 8px",borderRadius:5,border:"1px solid #d1d5db",fontSize:12,width:"100%",boxSizing:"border-box"},lbl:{fontSize:10,fontWeight:600,color:"#6b7280",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:2},fsel:{padding:"5px 8px",borderRadius:5,border:"1px solid #d1d5db",fontSize:12,color:"#374151",cursor:"pointer"}};

  if(loading)return<div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",fontSize:14,color:"#6b7280"}}>Loading...</div>;

  return(<div style={{minHeight:"100vh"}}>
    {editJob&&<EditModal job={editJob} refData={refData} onSave={handleSaveEdit} onDelete={handleDeleteJob} onClose={()=>setEditJob(null)} isAdmin={user?.role==='admin'}/>}
    {scopeParent&&<AddScopeModal parentJob={scopeParent} refData={refData} onSave={handleAddScope} onClose={()=>setScopeParent(null)}/>}

    {/* HEADER */}
    <div style={{background:"linear-gradient(135deg,#0f172a,#1e293b)",padding:"16px 24px 14px",color:"white"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
        <div><div style={{fontSize:10,fontWeight:600,letterSpacing:"0.14em",color:"#64748b",textTransform:"uppercase",marginBottom:2}}>James River Exteriors</div><h1 style={{fontSize:22,fontWeight:700,letterSpacing:"-0.02em"}}>Production Board</h1></div>
        <div style={{display:"flex",alignItems:"center",gap:12}}>
          <span style={{fontSize:12,color:"#94a3b8"}}>{user?.display_name} {user?.role==='admin'&&<span style={{fontSize:9,padding:"1px 5px",borderRadius:3,backgroundColor:"rgba(255,255,255,0.15)",marginLeft:4}}>ADMIN</span>}</span>
          <button onClick={logout} style={{padding:"5px 12px",borderRadius:5,border:"1px solid rgba(255,255,255,0.2)",background:"transparent",color:"#94a3b8",fontSize:11,fontWeight:600,cursor:"pointer"}}>Sign Out</button>
        </div>
      </div>
      <div style={{display:"flex",gap:20,flexWrap:"wrap"}}>
        {Object.entries(STATUS_CFG).map(([k,c])=><div key={k} style={{display:"flex",alignItems:"center",gap:6}}><div style={{width:8,height:8,borderRadius:"50%",backgroundColor:c.color}}/><span style={{fontSize:11,color:"#94a3b8"}}>{c.label}</span><span style={{fontSize:15,fontWeight:700,fontFamily:"'IBM Plex Mono',monospace"}}>{byStatus[k]?.length||0}</span></div>)}
      </div>
    </div>

    {/* CONTROLS */}
    <div style={{padding:"10px 24px",display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",backgroundColor:"white",borderBottom:"1px solid #e5e7eb"}}>
      {["board","crew","type","calendar","list","inbox"].map(v=><button key={v} onClick={()=>setView(v)} style={{padding:"5px 12px",borderRadius:6,border:view===v?"1px solid #2563eb":"1px solid #d1d5db",background:view===v?"#eff6ff":"white",color:view===v?"#2563eb":"#374151",fontSize:12,fontWeight:600,cursor:"pointer"}}>{({board:"Status Board",crew:"By Crew",type:"By Type",calendar:"Calendar",list:"List",inbox:"Inbox"})[v]}</button>)}
      <div style={{width:1,height:24,backgroundColor:"#e5e7eb",margin:"0 4px"}}/>
      <select value={fDiv} onChange={e=>{setFDiv(e.target.value);setFCrew("All")}} style={S.fsel}><option value="All">All Types</option>{Object.keys(DIVISIONS).map(d=><option key={d}>{d}</option>)}</select>
      <select value={fPM} onChange={e=>setFPM(e.target.value)} style={S.fsel}><option value="All">All PMs</option>{(refData?.pms||[]).map(p=><option key={p}>{p}</option>)}</select>
      <select value={fCrew} onChange={e=>setFCrew(e.target.value)} style={S.fsel}><option value="All">All Crews</option>{crewNames.map(c=><option key={c}>{c}</option>)}</select>
      <div style={{flex:1}}/>
      <button onClick={refreshJobs} style={{padding:"6px 12px",borderRadius:6,border:"1px solid #d1d5db",background:"white",fontSize:12,fontWeight:600,cursor:"pointer",color:"#374151"}}>↻</button>
      <button onClick={()=>setShowAdd(!showAdd)} style={{padding:"6px 14px",borderRadius:6,border:"none",background:showAdd?"#6b7280":"#2563eb",color:"white",fontSize:12,fontWeight:600,cursor:"pointer"}}>{showAdd?"Cancel":"+ Add Job"}</button>
    </div>

    {/* ADD FORM */}
    {showAdd&&(
      <div style={{padding:"14px 24px",backgroundColor:"#f0f9ff",borderBottom:"1px solid #bae6fd"}}>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))",gap:8,alignItems:"end"}}>
          <div><div style={S.lbl}>Job Name</div><input value={nj.name} onChange={e=>setNj({...nj,name:e.target.value})} style={S.inp} placeholder="Job name"/></div>
          <div><div style={S.lbl}>Location</div><input value={nj.location} onChange={e=>setNj({...nj,location:e.target.value})} style={S.inp} placeholder="City"/></div>
          <div><div style={S.lbl}>Job Type</div><select value={nj.division} onChange={e=>setNj({...nj,division:e.target.value,crew:"",labor_type:""})} style={S.inp}>{Object.keys(DIVISIONS).map(d=><option key={d}>{d}</option>)}</select></div>
          <div><div style={S.lbl}>PM</div><select value={nj.pm} onChange={e=>setNj({...nj,pm:e.target.value})} style={S.inp}>{(refData?.pms||[]).map(p=><option key={p}>{p}</option>)}</select></div>
          <div><div style={S.lbl}>Site Super</div><input value={nj.site_super} onChange={e=>setNj({...nj,site_super:e.target.value})} style={S.inp} placeholder="e.g. R. Dawson"/></div>
          <div><div style={S.lbl}>Crew</div><select value={nj.crew} onChange={e=>setNj({...nj,crew:e.target.value,labor_type:(nj.division==="Unit Masonry"&&e.target.value)?"JRE":""})} style={S.inp}><option value="">Unassigned</option>{addCrews.map(c=><option key={c}>{c}</option>)}</select></div>
          {showLT&&<div><div style={S.lbl}>Labor Type</div><select value={nj.labor_type} onChange={e=>setNj({...nj,labor_type:e.target.value})} style={S.inp}><option value="JRE">JRE (In-House)</option><option value="MMA">MMA (Sub)</option></select></div>}
          <div><div style={S.lbl}>Status</div><select value={nj.status} onChange={e=>setNj({...nj,status:e.target.value})} style={S.inp}>{Object.entries(STATUS_CFG).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></div>
          <div><div style={S.lbl}>Start</div><input type="date" value={nj.start_date} onChange={e=>setNj({...nj,start_date:e.target.value})} style={S.inp}/></div>
          <div><div style={S.lbl}>End</div><input type="date" value={nj.end_date} onChange={e=>setNj({...nj,end_date:e.target.value})} style={S.inp}/></div>
          <div><div style={S.lbl}>Milestone</div><input value={nj.next_milestone} onChange={e=>setNj({...nj,next_milestone:e.target.value})} style={S.inp} placeholder="e.g. Scaffold 3/1"/></div>
          <div style={{display:"flex",alignItems:"end"}}><button onClick={handleAdd} style={{padding:"7px 20px",borderRadius:6,border:"none",background:"#16a34a",color:"white",fontSize:12,fontWeight:600,cursor:"pointer",width:"100%"}}>Add</button></div>
        </div>
      </div>
    )}

    {/* ═══════ VIEWS ═══════ */}
    <div style={{padding:"16px 24px 32px"}}>
      {/* STATUS BOARD */}
      {view==="board"&&<div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:12,alignItems:"start"}}>
        {BOARD_COLUMNS.map((statuses,ci)=>{
          const primary=STATUS_CFG[statuses[0]];
          const colJobs=statuses.flatMap(s=>byStatus[s]||[]);
          const colLabel=statuses.length>1?statuses.map(s=>STATUS_CFG[s].label).join(" / "):primary.label;
          return<div key={ci}>
            <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:10,padding:"8px 10px",backgroundColor:primary.bg,borderRadius:8,border:`1px solid ${primary.border}`}}>
              <span style={{fontSize:14}}>{primary.icon}</span><span style={{fontSize:12,fontWeight:700,color:primary.color}}>{colLabel}</span><span style={{marginLeft:"auto",fontSize:13,fontWeight:700,fontFamily:"'IBM Plex Mono',monospace",color:primary.color}}>{colJobs.length}</span>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              {colJobs.map(j=><JobCard key={j.id} job={j} expanded={expId===j.id} onToggle={()=>setExpId(expId===j.id?null:j.id)} canEdit={canEditJob(j)} onEdit={setEditJob} onAddScope={setScopeParent} refData={refData}/>)}
              {!colJobs.length&&<div style={{padding:20,textAlign:"center",fontSize:12,color:"#9ca3af",fontStyle:"italic"}}>No jobs</div>}
            </div>
          </div>;
        })}
      </div>}

      {/* BY CREW */}
      {view==="crew"&&<div style={{display:"flex",flexDirection:"column",gap:16}}>
        {Object.entries(byCrew).sort(([a],[b])=>a==="Unassigned"?1:b==="Unassigned"?-1:a.localeCompare(b)).map(([cn,cj])=>{
          const isMasonry=JRE_MASONRY.includes(cn),jre=isMasonry?cj.filter(j=>j.labor_type==="JRE").length:0,mma=isMasonry?cj.filter(j=>j.labor_type==="MMA").length:0,act=cj.filter(j=>j.status==="active"||j.status==="delayed").length;
          return<div key={cn}>
            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:8,padding:"8px 12px",backgroundColor:cn==="Unassigned"?"#fef3c7":"#f0fdf4",borderRadius:8,border:`1px solid ${cn==="Unassigned"?"#fde68a":"#bbf7d0"}`,flexWrap:"wrap"}}>
              <span style={{fontSize:13,fontWeight:700,color:cn==="Unassigned"?"#92400e":"#166534"}}>{cn}</span>
              <span style={{fontSize:11,color:"#6b7280"}}>{cj.length} job{cj.length!==1?"s":""}</span>
              {isMasonry&&<>{jre>0&&<span style={{fontSize:10,fontWeight:600,padding:"2px 6px",borderRadius:4,backgroundColor:"#dcfce7",color:"#15803d"}}>{jre} In-House</span>}{mma>0&&<span style={{fontSize:10,fontWeight:600,padding:"2px 6px",borderRadius:4,backgroundColor:"#fce7f3",color:"#be185d"}}>{mma} MMA</span>}</>}
              {!isMasonry&&cn!=="Unassigned"&&act>1&&<span style={{fontSize:10,fontWeight:600,padding:"2px 6px",borderRadius:4,backgroundColor:"#fef2f2",color:"#dc2626"}}>{act} active</span>}
            </div>
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(280px,1fr))",gap:8}}>
              {cj.map(j=><JobCard key={j.id} job={j} expanded={expId===j.id} onToggle={()=>setExpId(expId===j.id?null:j.id)} canEdit={canEditJob(j)} onEdit={setEditJob} onAddScope={setScopeParent} refData={refData}/>)}
            </div>
          </div>;
        })}
      </div>}

      {/* BY TYPE */}
      {view==="type"&&<div style={{display:"flex",flexDirection:"column",gap:16}}>
        {Object.entries(DIVISIONS).filter(([k])=>byDiv[k]?.length).map(([dn,dc])=><div key={dn}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:8,padding:"8px 12px",backgroundColor:dc.bg,borderRadius:8,borderLeft:`4px solid ${dc.color}`,border:`1px solid ${dc.color}22`,flexWrap:"wrap"}}>
            <span style={{fontSize:13,fontWeight:700,color:dc.color}}>{dn}</span>
            <span style={{fontSize:11,color:"#6b7280"}}>{byDiv[dn].length} job{byDiv[dn].length!==1?"s":""}</span>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(280px,1fr))",gap:8}}>
            {byDiv[dn].map(j=><JobCard key={j.id} job={j} expanded={expId===j.id} onToggle={()=>setExpId(expId===j.id?null:j.id)} canEdit={canEditJob(j)} onEdit={setEditJob} onAddScope={setScopeParent} refData={refData}/>)}
          </div>
        </div>)}
      </div>}

      {/* CALENDAR */}
      {view==="calendar"&&<CalendarView jobs={filtered} calMode={calMode} setCalMode={setCalMode}/>}

      {/* LIST */}
      {view==="list"&&<div style={{backgroundColor:"white",borderRadius:10,overflow:"hidden",border:"1px solid #e5e7eb"}}>
        <div style={{display:"grid",gridTemplateColumns:"2fr 0.9fr 1fr 0.6fr 0.7fr 0.6fr 0.5fr 1.3fr",padding:"10px 14px",backgroundColor:"#f9fafb",borderBottom:"1px solid #e5e7eb",fontSize:10,fontWeight:700,color:"#6b7280",textTransform:"uppercase",letterSpacing:"0.06em"}}>
          <div>Job</div><div>Type</div><div>Crew</div><div>PM</div><div>Super</div><div>Status</div><div>%</div><div>Milestone</div>
        </div>
        {filtered.sort((a,b)=>(STATUS_CFG[a.status]?.order||0)-(STATUS_CFG[b.status]?.order||0)).map((job,i)=>{
          const d=DIVISIONS[job.division]||{color:"#6b7280",bg:"#f9fafb"};const sc=STATUS_CFG[job.status]||{color:"#6b7280"};
          return<div key={job.id} onClick={()=>{if(canEditJob(job))setEditJob(job)}} style={{display:"grid",gridTemplateColumns:"2fr 0.9fr 1fr 0.6fr 0.7fr 0.6fr 0.5fr 1.3fr",padding:"10px 14px",borderBottom:"1px solid #f3f4f6",cursor:"pointer",alignItems:"center",backgroundColor:i%2===0?"white":"#fafbfc",transition:"background 0.15s"}} onMouseEnter={e=>e.currentTarget.style.backgroundColor="#f5f7ff"} onMouseLeave={e=>e.currentTarget.style.backgroundColor=i%2===0?"white":"#fafbfc"}>
            <div><div style={{fontSize:13,fontWeight:600}}>{job.name}</div><div style={{fontSize:11,color:"#9ca3af"}}>{job.location} · {fmtD(job.start_date)} – {fmtD(job.end_date)}</div></div>
            <div><span style={{fontSize:9,fontWeight:700,padding:"2px 6px",borderRadius:3,backgroundColor:d.bg,color:d.color,textTransform:"uppercase"}}>{job.division}</span></div>
            <div style={{fontSize:12}}><CrewTag crew={job.crew} laborType={job.labor_type} compact/></div>
            <div style={{fontSize:12}}>{job.pm}</div>
            <div style={{fontSize:12,color:"#6b7280"}}>{job.site_super||"—"}</div>
            <div style={{display:"flex",alignItems:"center",gap:4}}><span style={{width:7,height:7,borderRadius:"50%",backgroundColor:sc.color}}/><span style={{fontSize:11,fontWeight:600,color:sc.color}}>{sc.label?.split(" ")[0]}</span></div>
            <div style={{fontSize:12,fontWeight:700,fontFamily:"'IBM Plex Mono',monospace",color:d.color}}>{job.status==="pending"?"—":`${job.progress}%`}</div>
            <div style={{fontSize:11,color:"#6b7280"}}>{job.next_milestone||"—"}</div>
          </div>;
        })}
      </div>}

      {/* INBOX */}
      {view==="inbox"&&<InboxView apiFetch={apiFetch} user={user} refreshJobs={refreshJobs}/>}
    </div>

    {/* LEGEND */}
    <div style={{padding:"0 24px 24px",display:"flex",gap:10,flexWrap:"wrap"}}>
      {Object.entries(DIVISIONS).map(([k,d])=><div key={k} style={{display:"flex",alignItems:"center",gap:4}}><div style={{width:10,height:10,borderRadius:2,backgroundColor:d.bg,borderLeft:`3px solid ${d.color}`}}/><span style={{fontSize:10,color:"#6b7280"}}>{k}</span></div>)}
    </div>
  </div>);
}

function App(){return<AuthProvider><AuthSwitch/></AuthProvider>}
function AuthSwitch(){const{user}=useAuth();return user?<Dashboard/>:<LoginPage/>}
ReactDOM.createRoot(document.getElementById('root')).render(<App/>);
</script>
</body>
</html>
