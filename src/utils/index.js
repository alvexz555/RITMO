/* RITMO · utilitários (movido do monolito, sem alteração) */
const DAY = () => new Date().toISOString().slice(0,10);
const $ = id => document.getElementById(id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now()+"_"+Math.random().toString(16).slice(2));
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
const esc = value => String(value ?? "").replace(/[&<>"']/g,c=>({
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
}[c]));
const dateLabel = iso => {
  if(!iso)return "";
  const [y,m,d]=iso.split("-").map(Number);
  return new Intl.DateTimeFormat("pt-BR",{day:"2-digit",month:"short",year:"numeric"}).format(new Date(y,m-1,d));
};
const dateKey = date => date.toISOString().slice(0,10);
const weekStart = (date = new Date()) => {
  const d = new Date(date);
  d.setHours(0,0,0,0);
  d.setDate(d.getDate()-((d.getDay()+6)%7));
  return dateKey(d);
};

export { DAY, $, uid, clamp, esc, dateLabel, dateKey, weekStart };
