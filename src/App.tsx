import React, { useState, useEffect, useCallback, useRef } from "react";

// ── SUPABASE ──────────────────────────────────────────────────────────────────
const SB_URL = "https://ukqfxyarurvrxjtumjfm.supabase.co";
const SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVrcWZ4eWFydXJ2cnhqdHVtamZtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk2MjcxMzYsImV4cCI6MjA5NTIwMzEzNn0.5SpZ5q4B1-qB5IcPFNUCFcxoKJuddThph_A16mE3gMk";

// Kasa Supabase - sadece hasta kontrolü için
const KASA_URL = "https://pwcyawsgjzjcydcisyvy.supabase.co";
const KASA_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB3Y3lhd3NnanpqY3lkY2lzeXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNDA4MDEsImV4cCI6MjA5NDcxNjgwMX0.gnee9oYsFpxzdb_-H-JtRC2fU0Imj2Dajybt7or9a0Y";

// Clinic2026 (Dr Duygu Randevu Sistemi) — sadece okuma
const DR_URL = "https://yvueomvcxwmhywxdfzgo.supabase.co";
const DR_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl2dWVvbXZjeHdtaHl3eGRmemdvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA2OTYzNjYsImV4cCI6MjEwNjI3MjM2Nn0.ZwABm9TiRTbvn2665JXbQY3TAZ4bKy6W9NOyfXMoLiE";
function DR_HDR(){ return {"Content-Type":"application/json","apikey":DR_KEY,"Authorization":"Bearer "+DR_KEY}; }
async function drRandevulariCek(tarih){
  const startISO = new Date(tarih + "T00:00:00+03:00").toISOString();
  const endISO   = new Date(tarih + "T23:59:59+03:00").toISOString();
  const r = await fetch(
    `${DR_URL}/rest/v1/dr_randevular?select=id,baslangic,bitis,durum,notlar,hastalar(id,ad,soyad,telefon),hizmetler(id,ad)&baslangic=gte.${encodeURIComponent(startISO)}&baslangic=lte.${encodeURIComponent(endISO)}&order=baslangic.asc`,
    { headers: DR_HDR() }
  );
  if(!r.ok) throw new Error("Dr randevuları çekilemedi");
  return (await r.json()).filter(d => d.durum !== "iptal").map(d => {
    const saatTR = new Date(d.baslangic).toLocaleTimeString("tr-TR", { timeZone: "Europe/Istanbul", hour: "2-digit", minute: "2-digit", hour12: false });
    const ad = d.hastalar ? `${d.hastalar.ad || ""} ${d.hastalar.soyad || ""}`.trim().toLocaleUpperCase("tr") : "?";
    return { drRandevuId: d.id, tarih, saat: saatTR, hasta: ad, tel: d.hastalar?.telefon || "", islem: d.hizmetler?.ad || "", notlar: d.notlar || "", durum: d.durum };
  });
}
// ── TELEFON NORMALIZE ────────────────────────────────────────────────────────
function telefonNormalize(v){
  let d=String(v??'').replace(/\D/g,'');
  d=d.replace(/^00/,'');
  if(d.startsWith('90')&&d.length>=12) d=d.slice(2);
  if(d.startsWith('0')&&d.length===11) d=d.slice(1);
  return d;
}
function telefonGecerliMi(v){ return telefonNormalize(v).length===10; }

// +90 etiketli, sayaçlı telefon giriş kutusu
function TelInput({value,onChange,style:st,placeholder}){
  const norm=telefonNormalize(value);
  const hane=norm.length;
  return(
    <div>
      <div style={{display:"flex",alignItems:"center",gap:0}}>
        <span style={{background:"#f0f0ed",border:"1px solid #ddd",borderRight:"none",borderRadius:"8px 0 0 8px",padding:"8px 10px",fontSize:14,color:"#555",fontWeight:600,whiteSpace:"nowrap"}}>+90</span>
        <input value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder||"5XX XXX XX XX"} style={{...st,borderRadius:"0 8px 8px 0",borderLeft:"none",flex:1}} inputMode="tel"/>
        <span style={{fontSize:11,color:hane===10?"#16a34a":"#999",marginLeft:8,whiteSpace:"nowrap",fontWeight:hane===10?700:400}}>{hane}/10</span>
      </div>
      <div style={{fontSize:11,color:"#999",marginTop:3}}>Başında 0 olmadan 10 hane yazın. Örnek: 5321234567</div>
    </div>
  );
}

// ── VIP hasta (Dr. Duygu sitesiyle aynı kriterler) ───────────────────────────
const VIP_MIN_GELIS = 3;          // son 1 yılda en az 3 gelmiş randevu
const VIP_AY_ESIK = 20000;        // herhangi bir ayda ödenen tutar (TL)
const VIP_YIL_ESIK = 50000;       // son 1 yılda toplam ödenen tutar (TL)
async function vipHesapla(drRandevuIdleri){
  // dr_randevu_id -> {vip, geldi, ay, yil}. Eşleştirme Dr. hasta numarasıyla yapılır (telefonla değil).
  const sonuc = {};
  if(!drRandevuIdleri.length) return sonuc;
  const rm = {}; // randevu -> hasta_id
  for(let i=0;i<drRandevuIdleri.length;i+=80){
    const r = await fetch(`${DR_URL}/rest/v1/dr_randevular?id=in.(${drRandevuIdleri.slice(i,i+80).join(",")})&select=id,hasta_id`,{headers:DR_HDR()});
    if(!r.ok) return sonuc;
    (await r.json()).forEach(x=>{ if(x.hasta_id) rm[x.id]=x.hasta_id; });
  }
  const hastalar = [...new Set(Object.values(rm))];
  if(!hastalar.length) return sonuc;
  const geldi = Object.fromEntries(hastalar.map(h=>[h,0]));
  const birYil = new Date(Date.now()-365*24*3600*1000).toISOString();
  for(let i=0;i<hastalar.length;i+=50){
    const r = await fetch(`${DR_URL}/rest/v1/dr_randevular?hasta_id=in.(${hastalar.slice(i,i+50).join(",")})&durum=in.(gerceklesti,kasaya_gonderildi)&baslangic=gte.${encodeURIComponent(birYil)}&select=hasta_id&limit=10000`,{headers:DR_HDR()});
    if(r.ok) (await r.json()).forEach(x=>{ geldi[x.hasta_id]=(geldi[x.hasta_id]||0)+1; });
  }
  const ciro = {};
  try{
    for(let i=0;i<hastalar.length;i+=80){
      const r = await fetch(`${KASA_URL}/rest/v1/dr_hasta_ciro?hasta_id=in.(${hastalar.slice(i,i+80).join(",")})&select=hasta_id,en_yuksek_ay,son_yil_toplam`,{headers:{apikey:KASA_KEY,Authorization:"Bearer "+KASA_KEY}});
      if(!r.ok) break; // görünüm yoksa sadece geliş sayısı ölçütü çalışır
      (await r.json()).forEach(x=>{ ciro[x.hasta_id]={ay:Number(x.en_yuksek_ay)||0,yil:Number(x.son_yil_toplam)||0}; });
    }
  }catch{}
  Object.entries(rm).forEach(([rid,hid])=>{
    const g=geldi[hid]||0, ay=ciro[hid]?.ay||0, yil=ciro[hid]?.yil||0;
    if(g>=VIP_MIN_GELIS||ay>=VIP_AY_ESIK||yil>=VIP_YIL_ESIK) sonuc[rid]={vip:true,geldi:g,ay,yil};
  });
  return sonuc;
}
function vipMetni(b){
  const p=[`son 1 yılda ${b.geldi} kez geldi`];
  if(b.yil>=VIP_YIL_ESIK) p.push(`son 1 yılda ${Math.round(b.yil).toLocaleString("tr-TR")} ₺`);
  if(b.ay>=VIP_AY_ESIK) p.push(`en yüksek ay ${Math.round(b.ay).toLocaleString("tr-TR")} ₺`);
  return "VIP · "+p.join(" · ");
}
function VipRozet({bilgi}){
  if(!bilgi?.vip) return null;
  return <span title={vipMetni(bilgi)} style={{display:"inline-flex",alignItems:"center",gap:3,marginLeft:6,flexShrink:0,verticalAlign:"middle",fontSize:10,fontWeight:800,letterSpacing:".05em",color:"#fff",background:"linear-gradient(135deg,#f59e0b,#d97706)",padding:"1px 6px",borderRadius:4}}>👑 VIP</span>;
}
const HDR_BASE = { "Content-Type":"application/json", "apikey":SB_KEY };
// Giriş yapan kullanıcının kendi oturum anahtarı — login sonrası ve arka planda periyodik olarak güncellenir.
// Giriş yapılmamışsa (ör. giriş ekranı) anon anahtara düşer.
let CURRENT_TOKEN = null;
function HDR(){
  return { ...HDR_BASE, "Authorization":"Bearer "+(CURRENT_TOKEN||SB_KEY) };
}

// ── AUTH ─────────────────────────────────────────────────────────────────────
async function sbLogin(email, sifre){
  const r=await fetch(`${SB_URL}/auth/v1/token?grant_type=password`,{
    method:"POST",
    headers:{"Content-Type":"application/json","apikey":SB_KEY},
    body:JSON.stringify({email,password:sifre})
  });
  const data=await r.json();
  if(!r.ok) throw new Error(data.error_description||data.msg||"Giriş hatası");
  return data;
}

async function sbLogout(token){
  await fetch(`${SB_URL}/auth/v1/logout`,{
    method:"POST",
    headers:{"Content-Type":"application/json","apikey":SB_KEY,"Authorization":"Bearer "+token}
  });
}

async function sbTokenYenile(refreshToken){
  const r=await fetch(`${SB_URL}/auth/v1/token?grant_type=refresh_token`,{
    method:"POST",
    headers:{"Content-Type":"application/json","apikey":SB_KEY},
    body:JSON.stringify({refresh_token:refreshToken})
  });
  const data=await r.json();
  if(!r.ok) throw new Error(data.error_description||data.msg||"Oturum yenilenemedi");
  return data;
}

async function kullaniciBilgi(token){
  const r=await fetch(`${SB_URL}/rest/v1/kullanicilar?select=login_name,rol`,{
    headers:{"Content-Type":"application/json","apikey":SB_KEY,"Authorization":"Bearer "+token}
  });
  if(!r.ok) throw new Error("Kullanıcı bilgisi alınamadı");
  const data=await r.json();
  return data[0]||null;
}


async function kasadaHastaVarMi(ad){
  try{
    const r=await fetch(`${KASA_URL}/rest/v1/hastalar?ad=ilike.*${encodeURIComponent(ad.trim())}*&select=id,ad`,{
      headers:{"Content-Type":"application/json","apikey":KASA_KEY,"Authorization":"Bearer "+KASA_KEY}
    });
    if(!r.ok) return [];
    return r.json();
  } catch(e){ return []; }
}

async function sbGet(tablo, params=""){
  const SAYFA=1000;
  let tumKayitlar=[];
  let bas=0;
  while(true){
    const r = await fetch(`${SB_URL}/rest/v1/${tablo}?${params}&order=id.asc`, {
      headers:{...HDR(),"Prefer":"return=representation","Range-Unit":"items","Range":`${bas}-${bas+SAYFA-1}`}
    });
    if(!r.ok) throw new Error(await r.text());
    const parca = await r.json();
    tumKayitlar = tumKayitlar.concat(parca);
    if(parca.length < SAYFA) break;
    bas += SAYFA;
  }
  return tumKayitlar;
}
async function sbInsert(tablo, data){
  const r = await fetch(`${SB_URL}/rest/v1/${tablo}`, {method:"POST", headers:{...HDR(),"Prefer":"return=representation"}, body:JSON.stringify(data)});
  if(!r.ok) throw new Error(await r.text());
  return r.json();
}
async function sbUpdate(tablo, id, data){
  const r = await fetch(`${SB_URL}/rest/v1/${tablo}?id=eq.${id}`, {method:"PATCH", headers:{...HDR(),"Prefer":"return=representation"}, body:JSON.stringify(data)});
  if(!r.ok) throw new Error(await r.text());
  return r.json();
}
async function sbDelete(tablo, id){
  const r = await fetch(`${SB_URL}/rest/v1/${tablo}?id=eq.${id}`, {method:"DELETE", headers:HDR()});
  if(!r.ok) throw new Error(await r.text());
}
async function sbUploadFile(path, file){
  const r = await fetch(`${SB_URL}/storage/v1/object/${EPILASYON_BUCKET}/${path}`, {
    method:"POST",
    headers:{"apikey":SB_KEY,"Authorization":"Bearer "+(CURRENT_TOKEN||SB_KEY),"Content-Type":file.type||"application/octet-stream","x-upsert":"true"},
    body:file
  });
  if(!r.ok) throw new Error(await r.text());
  return `${SB_URL}/storage/v1/object/public/${EPILASYON_BUCKET}/${path}`;
}

// ── localStorage ────────────────────────────────────────────────────────────
function useLocalStorage(key, init) {
  const [state, setState] = useState(() => {
    try { const v = window.localStorage.getItem(key); return v ? JSON.parse(v) : init; }
    catch { return init; }
  });
  const set = useCallback((value) => {
    setState(prev => {
      const v = typeof value === "function" ? value(prev) : value;
      try { window.localStorage.setItem(key, JSON.stringify(v)); } catch {}
      return v;
    });
  }, [key]);
  return [state, set];
}

// ── SABİTLER ─────────────────────────────────────────────────────────────────
const BOLGE_SURELER = {
  "T.Bacak":30,"T.Kol":15,"Göbek":15,"Sırt":30,"Yüz":15,
  "Koltukaltı":10,"Genital":10,"Ense":10,"Sakal Üstü":10,
  "Boyun":10,"Bel":15,"Göğüs Arası":10,"Omuz":15,"Popo":15,
  "Koltuk Altı":10,"Karbon":20,"Cilt Bakımı":75,"Forma":45,"Tüy Sarartma":20,
  "Çene":10,"Bıyık":10,"Kulak Önü":10,"Alın":10,"Göğüs Ucu":10,
  "Alt Bacak":15,"Üst Bacak":20,"Yarım Kol":10,"Gövde":30,
};
const ISLEM_KATEGORI = {"Karbon":"karbon","Cilt Bakımı":"cilt","Forma":"forma","Tüy Sarartma":"tuysarart"};
const RENK = {
  alex:      {bg:"#2d6a35",brd:"#3d8a47",label:"Alex Lazer (Yeşil)"},
  soprano:   {bg:"#5b3fa0",brd:"#7a55c8",label:"Soprano Lazer (Mor)"},
  cilt:      {bg:"#d6336c",brd:"#e8578a",label:"Cilt Bakımı (Pembe)"},
  karbon:    {bg:"#1a1a1a",brd:"#444444",label:"Karbon (Siyah)"},
  tuysarart: {bg:"#a07c10",brd:"#c9a020",label:"Tüy Sarartma (Sarı)"},
  gelmedi:   {bg:"#7a3f3f",brd:"#9b5050",label:"Gelmedi"},
  blok:      {bg:"#555",brd:"#777",label:"Blok"},
};
const SOPRANO_BOLGELER = ["T.Bacak","T.Kol","Göbek","Sırt","Yüz","Koltukaltı","Genital","Ense","Sakal Üstü","Boyun","Bel","Göğüs Arası","Omuz","Popo","Çene","Bıyık","Kulak Önü","Alın","Göğüs Ucu","Alt Bacak","Üst Bacak","Yarım Kol","Gövde","Karbon","Cilt Bakımı","Forma","Tüy Sarartma"];
const ALEX_BOLGELER    = ["T.Bacak","T.Kol","Göbek","Sırt","Yüz","Koltuk Altı","Genital","Ense","Sakal Üstü","Boyun","Bel","Göğüs Arası","Omuz","Popo","Çene","Bıyık","Kulak Önü","Alın","Göğüs Ucu","Alt Bacak","Üst Bacak","Yarım Kol","Gövde"];
const ODEME_TIPLERI    = ["Nakit","Kart","EFT","Ödeme Alınmadı"];
const DURUMLAR_ALEX    = ["Seans","Rütuş","Gelmedi"];
const DURUMLAR_SOPRANO = ["Seans","Gelmedi"];
const ROLLER = {yonetici:"Yönetici",sekreter:"Sekreter",personel:"Uygulayıcı",sorumlu:"Sorumlu"};

// ── EPİLASYON KARTI SABİTLERİ ────────────────────────────────────────────────
const EPILASYON_CIHAZLAR = ["Soprano","Alex","Nd:YAG"];
const DOKULME_SECENEKLERI = ["Az","Orta","İyi","Çok iyi"];
const EPILASYON_BUCKET = "epilasyon-fotolar";
const EPILASYON_UYGULAYICI_YEDEK = ["Gülserin","Hanife","Fatma","Gülşah","Vesile"];

const SAATLER = [];
for(let h=9;h<=20;h++) for(let m=0;m<60;m+=5){if(h===20&&m>0)break;SAATLER.push(`${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`);}

function timeToMin(t){const[h,m]=t.split(":").map(Number);return h*60+m;}
function minToTime(m){return `${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;}
function randevuBitisMs(r){
  return new Date(`${r.tarih}T${r.saat}:00`).getTime()+(r.sure||0)*60000;
}
function bildirimGorunurMu(r,aktifRol){
  // Uygulayıcı: her zaman görür.
  if(aktifRol==="personel")return true;
  // Sekreter: bu uyarılar onunla ilgili değil.
  if(aktifRol==="sekreter")return false;
  // Yönetici / Sorumlu (ve "owner" = yönetici kabul edildi): kademeli görünürlük
  const bugun=today();
  if(r.tarih<bugun)return true; // randevu günü tamamen geçmiş, ertesi güne taşınmış — artık herkese (yönetici/sorumlu) görünür
  if(r.tarih===bugun){
    const suan=Date.now();
    const saat18=new Date(`${bugun}T18:00:00`).getTime();
    if(suan<saat18)return false; // saat 18:00'dan önce yönetici/sorumluyu meşgul etme
    return (suan-randevuBitisMs(r))/(1000*60*60)>=1.5; // işlem bitişinden 1.5 saat geçmiş mi
  }
  return false;
}
const YENI_SAAT_TARIH="2026-12-01";
function odaBaslangicSaat(tarih){ return tarih&&tarih>=YENI_SAAT_TARIH?10*60:9*60; }
function odaKapanisSaat(oda,tarih){
  if(tarih&&tarih>=YENI_SAAT_TARIH) return 19*60;
  return oda==="alex"?19*60+30:19*60;
}
// Alex yeni düzen (Vesile/Gülşah haftalık dönüşümlü) bu tarihten itibaren.
// 1 Aralık 2026 öncesi: sabah 09:00-14:00, öğle arası 14:00-14:30, ö.s. 14:30-19:30
// 1 Aralık 2026 sonrası: sabah 10:00-14:00, öğle arası 14:00-15:00, ö.s. 15:00-19:00
// Öğle arası kodda sabit değil — takvimde "Öğle Arası" bloğu olarak duruyor.
const ALEX_YENI_DUZEN="2026-10-02";
const ALEX_DONUSUM_REF="2026-09-28"; // bu Pazartesi'nin haftası Vesile sabah, Gülşah öğleden sonra; her hafta yer değiştirir
function alexHaftaDuzeni(tarih){
  // tarih: "YYYY-MM-DD" → {sabah,ogle} (yeni düzen haftaları için)
  const d=new Date(tarih+"T00:00:00");const g=d.getDay();d.setDate(d.getDate()+(g===0?-6:1-g));
  const fark=Math.round((d-new Date(ALEX_DONUSUM_REF+"T00:00:00"))/(7*86400000));
  const vesileSabah=(((fark%2)+2)%2)===0;
  return vesileSabah?{sabah:"Vesile",ogle:"Gülşah"}:{sabah:"Gülşah",ogle:"Vesile"};
}

function today(){
  // Türkiye saat dilimine göre "bugün" — UTC bazlı toISOString() gece 00:00-03:00 arası yanlış gün verebiliyordu
  const parcalar=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Istanbul",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const y=parcalar.find(p=>p.type==="year").value,m=parcalar.find(p=>p.type==="month").value,d=parcalar.find(p=>p.type==="day").value;
  return `${y}-${m}-${d}`;
}
function addDays(d,n){const[y,mo,dy]=d.split("-").map(Number);const dt=new Date(y,mo-1,dy);dt.setDate(dt.getDate()+n);return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;}
function sonIsGunuTarihi(gunSayisi){
  // Bugünden geriye doğru, Pazar günlerini saymadan gunSayisi kadar iş günü geriye gider
  let tarih=today(),sayilan=0;
  while(sayilan<gunSayisi){
    tarih=addDays(tarih,-1);
    if(new Date(tarih+"T00:00:00").getDay()!==0)sayilan++;
  }
  return tarih;
}
function formatDate(d){const dt=new Date(d+"T00:00:00");return dt.toLocaleDateString("tr-TR",{weekday:"long",day:"numeric",month:"long",year:"numeric"});}
function formatDateShort(d){const dt=new Date(d+"T00:00:00");return dt.toLocaleDateString("tr-TR",{weekday:"short",day:"numeric",month:"short"});}
function nowTime(){return new Date().toLocaleTimeString("tr-TR",{hour:"2-digit",minute:"2-digit"});}
function dayOfWeek(d){return new Date(d+"T00:00:00").getDay();}

function dilimSayisi(sure){
  if(sure>=90) return 4;
  if(sure>60) return 3;
  if(sure>30) return 2;
  return 1;
}
function dilimSayisiBosluk(sure){
  if(sure>150) return 6;
  if(sure>90) return 5;
  return dilimSayisi(sure);
}

function islemRenk(bolgeler,oda,durum){
  if(durum==="Gelmedi") return RENK.gelmedi;
  if(oda==="alex") return RENK.alex;
  const kat=ISLEM_KATEGORI[bolgeler?.[0]];
  if(kat==="karbon") return RENK.karbon;
  if(kat==="cilt") return RENK.cilt;
  if(kat==="tuysarart") return RENK.tuysarart;
  return RENK.soprano;
}


// ── ANKET FONKSİYONLARI ──────────────────────────────────────────────────────
function anketToken(){return Math.random().toString(36).slice(2,8)+Date.now().toString(36);}
function anketTipi(oda,bolgeler){
  const b=bolgeler||[];
  if(b.includes("Cilt Bakımı")||b.includes("Karbon")||b.includes("Tüy Sarartma")) return "cilt";
  return "lazer";
}
async function anketOlustur(randevu){
  const token=anketToken();
  await sbInsert("anketler",{
    token,
    hasta:randevu.hasta,
    randevu_id:randevu.id,
    randevu_tarih:randevu.tarih,
    oda:randevu.oda,
    anket_tipi:anketTipi(randevu.oda,randevu.bolgeler),
    tamamlandi:false,
    olusturma_tarih:today()
  });
  return token;
}

// ── MAIN APP ──────────────────────────────────────────────────────────────────


// ── GİRİŞ EKRANI ─────────────────────────────────────────────────────────────
function GirisEkrani({onGiris}){
  const [loginName,setLoginName]=useState("");
  const [sifre,setSifre]=useState("");
  const [hata,setHata]=useState("");
  const [yukleniyor,setYukleniyor]=useState(false);

  async function girisYap(){
    if(!loginName.trim()||!sifre.trim()){setHata("Kullanıcı adı ve şifre gerekli.");return;}
    setYukleniyor(true);setHata("");
    try{
      const email=loginName.toLowerCase().trim()+"@klinik.local";
      const authRes=await fetch(SB_URL+"/auth/v1/token?grant_type=password",{
        method:"POST",
        headers:{"Content-Type":"application/json","apikey":SB_KEY},
        body:JSON.stringify({email,password:sifre})
      });
      const authData=await authRes.json();
      if(!authRes.ok) throw new Error("Kullanıcı adı veya şifre hatalı.");
      const email2=loginName.toLowerCase().trim()+"@klinik.local";
      const kulRes=await fetch(SB_URL+"/rest/v1/kullanicilar?email=eq."+encodeURIComponent(email2)+"&select=login_name,rol",{
        headers:{"Content-Type":"application/json","apikey":SB_KEY,"Authorization":"Bearer "+authData.access_token}
      });
      const kulData=await kulRes.json();
      if(!kulData||kulData.length===0) throw new Error("Kullanıcı bulunamadı.");
      CURRENT_TOKEN=authData.access_token;
      const kullanici={login_name:kulData[0].login_name,rol:kulData[0].rol,token:authData.access_token,refresh_token:authData.refresh_token};
      try{window.localStorage.setItem("kl_user",JSON.stringify(kullanici));}catch{}
      onGiris(kullanici);
    } catch(e){
      setHata(e.message||"Giriş başarısız.");
      setYukleniyor(false);
    }
  }

  return(
    <div style={{minHeight:"100vh",background:"#f5f4f1",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'DM Sans',system-ui,sans-serif",padding:16}}>
      <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;400;500;600&display=swap" rel="stylesheet"/>
      <div style={{background:"#fff",borderRadius:20,padding:"2.5rem 2rem",width:"100%",maxWidth:380,boxShadow:"0 8px 40px rgba(0,0,0,0.1)"}}>
        <div style={{textAlign:"center",marginBottom:28}}>
          <div style={{width:56,height:56,background:"linear-gradient(135deg,#a78bfa,#60a5fa)",borderRadius:16,margin:"0 auto 14px",display:"flex",alignItems:"center",justifyContent:"center",fontSize:24}}>🌸</div>
          <div style={{fontSize:18,fontWeight:700,color:"#1a1a2e"}}>LazerKlinik</div>
          <div style={{fontSize:13,color:"#888",marginTop:4}}>Dr. Duygu Coşkun Özbakır Kliniği</div>
        </div>
        <div style={{marginBottom:14}}>
          <div style={{fontSize:12,fontWeight:600,color:"#888",marginBottom:6,textTransform:"uppercase",letterSpacing:0.5}}>Kullanıcı Adı</div>
          <input autoFocus value={loginName} onChange={e=>setLoginName(e.target.value)} onKeyDown={e=>e.key==="Enter"&&girisYap()} placeholder="hanife, fatma, merve..." style={{width:"100%",padding:"11px 14px",border:"1.5px solid #ddd",borderRadius:10,fontSize:15,fontFamily:"inherit",outline:"none",boxSizing:"border-box"}}/>
        </div>
        <div style={{marginBottom:20}}>
          <div style={{fontSize:12,fontWeight:600,color:"#888",marginBottom:6,textTransform:"uppercase",letterSpacing:0.5}}>Şifre</div>
          <input type="password" value={sifre} onChange={e=>setSifre(e.target.value)} onKeyDown={e=>e.key==="Enter"&&girisYap()} placeholder="••••••••" style={{width:"100%",padding:"11px 14px",border:"1.5px solid #ddd",borderRadius:10,fontSize:15,fontFamily:"inherit",outline:"none",boxSizing:"border-box"}}/>
        </div>
        {hata&&<div style={{background:"#fee2e2",color:"#dc2626",padding:"10px 14px",borderRadius:8,fontSize:13,marginBottom:14}}>{hata}</div>}
        <button onClick={girisYap} disabled={yukleniyor} style={{width:"100%",padding:"13px",background:yukleniyor?"#a5b4fc":"#6366f1",color:"#fff",border:"none",borderRadius:10,fontSize:15,fontWeight:600,cursor:yukleniyor?"not-allowed":"pointer",fontFamily:"inherit"}}>
          {yukleniyor?"Giriş yapılıyor...":"Giriş Yap"}
        </button>
      </div>
    </div>
  );
}

export default function App() {
  // Login state - localStorage'dan oku
  const [aktifKullanici,setAktifKullanici] = useState(()=>{
    try{
      const u=window.localStorage.getItem("kl_user");
      const parsed=u?JSON.parse(u):null;
      if(parsed?.token)CURRENT_TOKEN=parsed.token; // sayfa ilk açıldığında, yenileme tamamlanmadan önce de doğru anahtar kullanılsın
      return parsed;
    }catch{return null;}
  });
  const [aktifRol,setAktifRol]       = useState(()=>{
    try{const u=window.localStorage.getItem("kl_user");const p=u?JSON.parse(u):null;return p?.rol||"sekreter";}catch{return "sekreter";}
  });
  const [aktifSekme,setAktifSekme]   = useState("takvim");
  const [seciliTarih,setSeciliTarih] = useState(today());
  const [yoneticiKilit,setYoneticiKilit] = useState(()=>{try{return window.localStorage.getItem("kl_yonetici_onay")!=="1";}catch{return true;}});
  const [dashboardKilit,setDashboardKilit] = useState(()=>{try{return window.localStorage.getItem("kl_dashboard_onay")!=="1";}catch{return false;}});
  const [sifreModal,setSifreModal]   = useState(null);
  function kullaniciEtiket(){
    return aktifKullanici?.login_name?`${aktifKullanici.login_name} (${ROLLER[aktifRol]})`:ROLLER[aktifRol];
  }

  const [randevular,setRandevular]   = useState([]);
  const [hastalar,setHastalar]       = useState([]);
  const [bekleme,setBekleme]         = useState([]);
  const [silLog,setSilLog]           = useState([]);
  const [gunIciLog,setGunIciLog]     = useState([]);
  const [bloklar,setBloklar]         = useState([]);
  const [yukleniyor,setYukleniyor]   = useState(true);
  const [modal,setModal]             = useState(null);
  const [epilasyonModal,setEpilasyonModal] = useState(null); // {hasta, randevu}
  const [toast,setToast]             = useState(null);

  const showToast=(msg,type="success")=>{setToast({msg,type});setTimeout(()=>setToast(null),2800);};

  // ── Yeni sürüm kontrolü: açık kalan sekmeler eski kodda kalmasın ──
  // Sunucudaki index.html'in işaret ettiği JS dosyası, bu sayfanın yüklediğinden farklıysa üstte "Yenile" bandı çıkar.
  const [yeniSurum,setYeniSurum]=useState(false);
  useEffect(()=>{
    const benim=[...document.querySelectorAll("script[src]")].map(x=>x.getAttribute("src")).find(x=>/assets\/index-[^/]+\.js/.test(x||""));
    if(!benim)return; // geliştirme ortamı
    let iptal=false;
    async function kontrol(){
      try{
        const html=await fetch("/?v="+Date.now(),{cache:"no-store"}).then(r=>r.text());
        const sunucu=(html.match(/assets\/index-[^"']+\.js/)||[])[0];
        if(!iptal&&sunucu&&!benim.includes(sunucu))setYeniSurum(true);
      }catch{}
    }
    const t=setInterval(kontrol,5*60*1000);
    const gor=()=>{if(document.visibilityState==="visible")kontrol();};
    document.addEventListener("visibilitychange",gor);
    kontrol();
    return()=>{iptal=true;clearInterval(t);document.removeEventListener("visibilitychange",gor);};
  },[]);

  function kullaniciGiris(k){
    if(k?.token)CURRENT_TOKEN=k.token;
    setAktifKullanici(k);
    setAktifRol(k.rol||"sekreter");
    setAktifSekme("takvim");
  }
  function cikisYap(){
    try{window.localStorage.removeItem("kl_user");window.localStorage.removeItem("kl_yonetici_onay");window.localStorage.removeItem("kl_dashboard_onay");}catch{}
    CURRENT_TOKEN=null;
    setAktifKullanici(null);
    setAktifRol("sekreter");
    setAktifSekme("takvim");
  }

  // Oturum token'ını canlı tutmak için: sayfa ilk açıldığında ve periyodik olarak (45 dakikada bir) yenile.
  // Veri yükleme token yenilemesini BEKLEMEZ — eski token'la hemen başlar.
  // Token yenilenince sessizce tekrar çeker (tokenYenilendi sayacıyla tetiklenir).
  const aktifKullaniciRef=useRef(aktifKullanici);
  useEffect(()=>{aktifKullaniciRef.current=aktifKullanici;},[aktifKullanici]);
  const [tokenYenilendi,setTokenYenilendi]=useState(0);
  useEffect(()=>{
    if(!aktifKullanici?.login_name)return;
    let iptal=false;
    async function yenile(){
      const guncelRefreshToken=aktifKullaniciRef.current?.refresh_token;
      if(!guncelRefreshToken){
        cikisYap();
        return;
      }
      try{
        const data=await sbTokenYenile(guncelRefreshToken);
        if(iptal)return;
        CURRENT_TOKEN=data.access_token;
        setAktifKullanici(prev=>{
          if(!prev)return prev;
          const yeni={...prev,token:data.access_token,refresh_token:data.refresh_token};
          try{window.localStorage.setItem("kl_user",JSON.stringify(yeni));}catch{}
          return yeni;
        });
        setTokenYenilendi(v=>v+1);
      }catch(e){
        if(!iptal)cikisYap();
      }
    }
    yenile();
    const interval=setInterval(yenile,45*60*1000);
    return()=>{iptal=true;clearInterval(interval);};
  },[aktifKullanici?.login_name]);



  useEffect(()=>{
    async function yukle(sessiz){
      try{
        if(!sessiz)setYukleniyor(true);
        const [r,h,b,sl,gl,bl]=await Promise.all([
          sbGet("randevular"),
          sbGet("hastalar"),
          sbGet("bekleme"),
          sbGet("sil_log","order=id.desc"),
          sbGet("gunici_log","order=id.desc"),
          sbGet("bloklar"),
        ]);
        const hastaMap={};
        h.forEach(hs=>{if(hs.ad)hastaMap[hs.ad.toLowerCase().trim()]={tel:hs.tel||"",cinsiyet:hs.cinsiyet||"Bayan"};});
        setRandevular(r.map(x=>({...x,bolgeler:x.bolgeler||[],log:x.log||[],tel:x.tel||(hastaMap[x.hasta?.toLowerCase().trim()]?.tel||""),cinsiyet:x.cinsiyet||(hastaMap[x.hasta?.toLowerCase().trim()]?.cinsiyet||"Bayan")})));
        setHastalar(h);
        setBekleme(b.map(x=>({...x,bolgeler:x.bolgeler||[]})));
        setSilLog(sl.map(x=>({...x,bolgeler:x.bolgeler||[]})));
        setGunIciLog(gl.map(x=>({...x,bolgeler:x.bolgeler||[]})));
        setBloklar(bl);
      } catch(e){ if(!sessiz)showToast("Veriler yüklenemedi: "+e.message,"error"); }
      finally{ if(!sessiz)setYukleniyor(false); }
    }
    yukle(false);
    // Sekme uzun süre açık kalabildiği için (özellikle uygulayıcılarda) arka planda sessizce tazele
    const interval=setInterval(()=>yukle(true),3*60*1000); // 3 dakikada bir
    function gorunurlukDegisti(){ if(document.visibilityState==="visible") yukle(true); }
    document.addEventListener("visibilitychange",gorunurlukDegisti);
    return()=>{clearInterval(interval);document.removeEventListener("visibilitychange",gorunurlukDegisti);};
  },[tokenYenilendi]);

  const gunR    = randevular.filter(r=>r.tarih===seciliTarih);
  const alexR   = gunR.filter(r=>r.oda==="alex").sort((a,b)=>timeToMin(a.saat)-timeToMin(b.saat));
  const sopR    = gunR.filter(r=>r.oda==="soprano").sort((a,b)=>timeToMin(a.saat)-timeToMin(b.saat));
  const gunB    = bloklar.filter(b=>b.tarih===seciliTarih);

  // ── Epilasyon kartı durumu (yeşil=seans var, sarı=sadece foto/not var, gri=hiç yok) ──
  const [epilasyonDurum,setEpilasyonDurum]=useState({}); // { "ad soyad (küçük harf)": "yesil"|"sari" }
  useEffect(()=>{
    let iptal=false;
    async function yukle(){
      const adlar=[...new Set(gunR.map(r=>r.hasta?.toLowerCase().trim()).filter(Boolean))];
      if(adlar.length===0)return;
      const idMap={}; // ad(küçük) -> hastalar.id
      hastalar.forEach(h=>{const k=h.ad?.toLowerCase().trim();if(k&&adlar.includes(k))idMap[k]=h.id;});
      const idler=[...new Set(Object.values(idMap))];
      if(idler.length===0)return;
      try{
        const [gecmisler,ziyaretler]=await Promise.all([
          sbGet("epilasyon_gecmis",`hasta_id=in.(${idler.join(",")})&select=hasta_id`),
          sbGet("epilasyon_ziyaretleri",`hasta_id=in.(${idler.join(",")})&select=hasta_id,tarih`),
        ]);
        if(iptal)return;
        const ziyaretIdSeti=new Set(ziyaretler.map(z=>z.hasta_id));
        const gecmisIdSeti=new Set(gecmisler.map(g=>g.hasta_id));
        // Bugünkü seans girilmiş mi? (seçili tarihe göre)
        const bugunZiyaretSeti=new Set(ziyaretler.filter(z=>z.tarih===seciliTarih).map(z=>z.hasta_id));
        const yeniDurum={};
        Object.entries(idMap).forEach(([ad,id])=>{
          if(ziyaretIdSeti.has(id))yeniDurum[ad]="yesil";
          else if(gecmisIdSeti.has(id))yeniDurum[ad]="sari";
          // Bugünkü seans durumu: "bugun_girildi" veya "bugun_girilmedi"
          if(bugunZiyaretSeti.has(id))yeniDurum[ad+"_bugun"]="girildi";
        });
        setEpilasyonDurum(yeniDurum);
      }catch(e){/* sessizce geç — bu sadece görsel bir gösterge */}
    }
    yukle();
    return()=>{iptal=true;};
  },[seciliTarih,randevular,hastalar]);

  function cakismaVar(oda,tarih,saat,sure,excludeId=null,hasta=null){
    const yB=timeToMin(saat),yE=yB+sure;
    const ayniHasta=r=>hasta&&r.hasta?.toLowerCase().trim()===hasta.toLowerCase().trim();
    const rc=randevular.filter(r=>r.oda===oda&&r.tarih===tarih&&r.id!==excludeId)
      .find(r=>{const b=timeToMin(r.saat),e=b+r.sure;return yB<e&&yE>b&&!(oda==="soprano"&&ayniHasta(r));});
    const bc=bloklar.filter(b=>b.oda===oda&&b.tarih===tarih&&b.baslik!=="DR_YOK")
      .find(b=>{const bb=timeToMin(b.saat),be=bb+b.sure;return yB<be&&yE>bb;});
    if(bc) return {tip:"blok",mesaj:`⛔ Bu saat bloklu: "${bc.baslik}" (${bc.saat}, ${bc.sure} dk).`};
    if(rc){
      // Soprano lazer, cilt bakımı, karbon, tüy sarartma, forma — hepsini Hanife yapıyor: aynı anda iki farklı hastaya randevu verilemez
      if(oda==="soprano") return {tip:"randevu",mesaj:`⛔ Bu saatte ${rc.hasta} adlı hastanın randevusu var (${rc.saat}, ${rc.sure} dk). Soprano, cilt bakımı, karbon ve tüy sarartmayı aynı personel (Hanife) yaptığı için aynı anda iki randevu verilemez.`};
      return {tip:"randevu",mesaj:`⚠️ Bu saatte ${rc.hasta} adlı hastanın randevusu var (${rc.saat}, ${rc.sure} dk).`};
    }
    return null;
  }

  async function randevuKaydet(data){
    // Geçmiş tarihe randevu kontrolü (sadece yeni randevularda)
    const tarihKontrol=data.tarih||seciliTarih;
    if(!data.id&&tarihKontrol<today()){
      showToast("Geçmiş tarihe randevu oluşturulamaz!","error");
      return false;
    }
    // Pazar günleri klinik kapalı — kesin engel (sadece yeni randevu oluşturmada; var olan eski kayıtların düzenlenmesini engellemiyor)
    if(!data.id&&new Date(tarihKontrol+"T00:00:00").getDay()===0){
      showToast("Pazar günleri kapalıyız, randevu oluşturulamaz.","error");
      return false;
    }
    // Düzenleme modunda tarih değiştiriliyorsa ve geçmişe alınmak isteniyorsa uyar
    if(data.id&&data.tarih&&data.tarih<today()){
      if(!window.confirm("⚠️ Randevuyu geçmiş bir tarihe taşımak istiyorsunuz. Devam etmek istiyor musunuz?")) return false;
    }
    const saatMin=timeToMin(data.saat);
    const bitisMin=saatMin+data.sure;
    const kapanisSaat=odaKapanisSaat(data.oda,tarihKontrol);
    const acilisSaat=odaBaslangicSaat(tarihKontrol);
    if(saatMin<acilisSaat){
      showToast(`Klinik ${minToTime(acilisSaat)}'dan önce açılmıyor — bu saate randevu oluşturulamaz.`,"error");
      return false;
    }
    if(bitisMin>kapanisSaat){
      showToast(`${data.oda==="alex"?"Alex":"Soprano"} odası ${minToTime(kapanisSaat)}'te kapanıyor — bu randevu o saatten sonra bitiyor, oluşturulamaz.`,"error");
      return false;
    }
    // Soprano çakışması: yeni randevuda veya saat/süre/tarih/oda değiştiyse kontrol et (eski kayıtların başka alanlarının düzenlenmesini engellemesin)
    const eskiKayit=data.id?randevular.find(x=>x.id===data.id):null;
    const zamanDegisti=!eskiKayit||eskiKayit.saat!==data.saat||eskiKayit.sure!==data.sure||eskiKayit.tarih!==tarihKontrol||eskiKayit.oda!==data.oda;
    const drYokVarMi=bloklar.filter(b=>b.baslik==="DR_YOK"&&b.tarih===tarihKontrol)
      .some(b=>{const bb=timeToMin(b.saat),be=bb+b.sure;return saatMin<be&&bitisMin>bb;});
    if(drYokVarMi){
      if(!window.confirm("⚠️ Bu zaman aralığında Dr. Duygu Hanım klinikte olmayacak. Yine de randevu oluşturmak istiyor musunuz?")) return false;
    }
    const cakisma=(data.oda!=="soprano"||zamanDegisti)?cakismaVar(data.oda,tarihKontrol,data.saat,data.sure,data.id,data.hasta):null;
    if(cakisma){
      if(cakisma.tip==="uyari"){
        if(!window.confirm(cakisma.mesaj)) return false;
      } else {
        showToast(cakisma.mesaj,"error");return false;
      }
    }
    const now=nowTime();
    try{
      if(data.id){
        const eskiR=randevular.find(r=>r.id===data.id);
        const aynıGunErteleme=eskiR&&data.tarih&&data.tarih!==eskiR.tarih&&eskiR.tarih===today();
        const yeniLog=[...(eskiR?.log||[]),{saat:now,kullanici:kullaniciEtiket(),islem:aynıGunErteleme?`AYNI_GUN_ERTELEME: ${eskiR.tarih} → ${data.tarih}`:"Randevu güncellendi"}];
        try{
          if((data.tarih||seciliTarih)===today()&&(aktifRol==="sekreter"||aktifRol==="personel")){
            const gl={deg_tarih:today(),deg_saat:now,kullanic:ROLLER[aktifRol],hasta:data.hasta,oda:data.oda,randevu_tarih:data.tarih,eski_saat:eskiR?.saat,eski_sure:eskiR?.sure,yeni_saat:data.saat,yeni_sure:data.sure,bolgeler:data.bolgeler||[]};
            const [ins]=await sbInsert("gunici_log",gl);
            setGunIciLog(prev=>[{...gl,id:ins.id,degTarih:gl.deg_tarih,degSaat:gl.deg_saat,kullanic:gl.kullanic,eskiSaat:gl.eski_saat,eskiSure:gl.eski_sure,yeniSaat:gl.yeni_saat,yeniSure:gl.yeni_sure},...prev]);
          }
        }catch(logErr){console.warn("Log kaydedilemedi:",logErr);}
        const sbData={oda:data.oda,hasta:data.hasta,hasta_id:data.hastaId,tarih:data.tarih||seciliTarih,saat:data.saat,sure:data.sure,bolgeler:data.bolgeler||[],durum:data.durum,odeme:data.odeme,notlar:data.notlar||"",tel:data.tel,cinsiyet:data.cinsiyet,log:yeniLog};
        await sbUpdate("randevular",data.id,sbData);
        setRandevular(prev=>prev.map(r=>r.id===data.id?{...r,...sbData,id:data.id}:r));
        showToast("Randevu güncellendi.");
      } else {
        const hastaObj2=hastalar.find(h=>h.id===data.hastaId)||hastalar.find(h=>h.ad?.toLowerCase().trim()===data.hasta?.toLowerCase().trim());
        const sbData={oda:data.oda,hasta:data.hasta,hasta_id:data.hastaId||hastaObj2?.id,tarih:data.tarih||seciliTarih,saat:data.saat,sure:data.sure,bolgeler:data.bolgeler||[],durum:data.durum||"Seans",odeme:data.odeme,notlar:data.notlar||"",tel:data.tel||hastaObj2?.tel||"",cinsiyet:data.cinsiyet||hastaObj2?.cinsiyet||"Bayan",log:[{saat:now,kullanici:kullaniciEtiket(),islem:"Randevu oluşturuldu"}]};
        const [ins]=await sbInsert("randevular",sbData);
        // hastalar tablosundan tel ve cinsiyet bilgisini al
        const hastaObj=hastalar.find(h=>h.ad?.toLowerCase().trim()===sbData.hasta?.toLowerCase().trim());
        setRandevular(prev=>[...prev,{...sbData,id:ins.id,tel:sbData.tel||hastaObj?.tel||"",cinsiyet:sbData.cinsiyet||hastaObj?.cinsiyet||"Bayan"}]);
        showToast("Randevu oluşturuldu.");
      }
      setModal(null);return true;
    } catch(e){showToast("Hata: "+e.message,"error");return false;}
  }

  async function durumGuncelle(id,durum,odeme,uygulayici){
    const now=nowTime();
    const r=randevular.find(x=>x.id===id);
    // Ödeme değişikliği logu
    const logMesajlar=[];
    if(durum&&durum!==r?.durum) logMesajlar.push(`Durum: ${r?.durum||"-"} → ${durum}`);
    else if(durum) logMesajlar.push(`Durum: ${durum} (onaylandı)`);
    if(odeme!==undefined&&odeme!==r?.odeme) logMesajlar.push(`Ödeme: ${r?.odeme||"Yok"} → ${odeme||"Yok"}`);
    if(uygulayici!==undefined&&uygulayici!==r?.uygulayici) logMesajlar.push(`Uygulayıcı: ${uygulayici||"Hanife"}`);
    const yeniLog=logMesajlar.length>0?[...(r?.log||[]),{saat:now,kullanici:kullaniciEtiket(),islem:logMesajlar.join(" | ")}]:(r?.log||[]);
    try{
      const guncel={...(durum?{durum}:{}),...(odeme!==undefined?{odeme}:{}),log:yeniLog,...(uygulayici!==undefined?{uygulayici:uygulayici||null}:{})};
      await sbUpdate("randevular",id,guncel);
      setRandevular(prev=>prev.map(x=>x.id!==id?x:{...x,...guncel}));
      showToast("Güncellendi.");
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function sonlandirVeKasayaGonder(r){
    try{
      // Aynı randevu daha önce kasaya gönderilmişse yeni satır açma; bekleyen kaydı güncelle.
      const kasaResp=await fetch(`${KASA_URL}/rest/v1/epilasyon_tamamlanan?randevu_id=eq.${r.id}&select=id,durum`,{
        headers:{"apikey":KASA_KEY,"Authorization":"Bearer "+KASA_KEY},
      });
      if(!kasaResp.ok) throw new Error(await kasaResp.text());
      const mevcut=(await kasaResp.json())?.[0];
      if(mevcut?.durum==="tamamlandi"){
        showToast("Bu hasta kasada zaten işlenmiş (ödeme alınmış) — düzeltme kasa sisteminden yapılmalı.","error");
        return false;
      }
      const ciltTipleri=["Cilt Bakımı","Karbon","Tüy Sarartma","Forma"];
      const ciltIslemi=(r.bolgeler||[]).find(b=>ciltTipleri.includes(b));
      const islemTipi=ciltIslemi||(r.oda==="alex"?"Alex Lazer":"Soprano Lazer");
      const govdeVeri={
        hasta_ad:r.hasta,hasta_tel:r.tel||null,cinsiyet:r.cinsiyet||null,
        tarih:r.tarih,oda:r.oda,islem_tipi:islemTipi,bolgeler:r.bolgeler||[],
        durum:"bekliyor",gonderen:kullaniciEtiket(),
      };
      let resp;
      if(mevcut){
        resp=await fetch(`${KASA_URL}/rest/v1/epilasyon_tamamlanan?id=eq.${mevcut.id}`,{
          method:"PATCH",
          headers:{"Content-Type":"application/json","apikey":KASA_KEY,"Authorization":"Bearer "+KASA_KEY,"Prefer":"return=representation"},
          body:JSON.stringify(govdeVeri),
        });
      }else{
        resp=await fetch(`${KASA_URL}/rest/v1/epilasyon_tamamlanan`,{
          method:"POST",
          headers:{"Content-Type":"application/json","apikey":KASA_KEY,"Authorization":"Bearer "+KASA_KEY,"Prefer":"return=representation"},
          body:JSON.stringify({randevu_id:r.id,...govdeVeri}),
        });
      }
      if(!resp.ok){
        const t=await resp.text();
        if(t.includes("duplicate key")||t.includes("23505")){
          showToast("Bu randevu az önce başka bir cihazdan kasaya gönderilmiş.","error");
          return false;
        }
        throw new Error(t);
      }
      const zaman=new Date().toISOString();
      await sbUpdate("randevular",r.id,{kasaya_gonderildi:zaman});
      setRandevular(prev=>prev.map(x=>x.id===r.id?{...x,kasaya_gonderildi:zaman}:x));
      showToast(mevcut?"Kasadaki kayıt güncellendi.":"Hasta kasaya gönderildi.");
      return true;
    }catch(e){showToast("Kasaya gönderilemedi: "+e.message,"error");return false;}
  }

  async function randevuHastaBilgisiDuzenle(r,yeniAd,yeniTel){
    const ad=yeniAd.trim(),tel=telefonNormalize(yeniTel);
    if(!ad){showToast("Ad soyad boş olamaz.","error");return false;}
    // Bu hastanın "hastalar" tablosunda kaydı var mı? (hasta_id ya da isimle eşleştir)
    const hastaKaydi=hastalar.find(h=>h.hasta_id&&r.hasta_id&&String(h.hasta_id)===String(r.hasta_id))
      ||hastalar.find(h=>h.ad?.toLowerCase().trim()===r.hasta?.toLowerCase().trim());
    if(hastaKaydi){
      // Varsa: hastalar tablosu + bu hastaya ait TÜM randevu kayıtları birlikte güncellenir
      const ok=await hastaGuncelle(hastaKaydi,ad,tel,hastaKaydi.cinsiyet||"Bayan");
      if(ok)setModal(null);
      return ok;
    }
    // Yoksa (hastalar tablosunda kaydı yoksa): sadece bu randevu kaydını güncelle
    const now=nowTime();
    const yeniLog=[...(r?.log||[]),{saat:now,kullanici:kullaniciEtiket(),islem:`Hasta bilgisi değiştirildi: "${r?.hasta}" → "${ad}"`}];
    try{
      await sbUpdate("randevular",r.id,{hasta:ad,tel,log:yeniLog});
      setRandevular(prev=>prev.map(x=>x.id!==r.id?x:{...x,hasta:ad,tel,log:yeniLog}));
      showToast("Hasta bilgileri güncellendi.");
      setModal(null);
      return true;
    }catch(e){showToast("Hata: "+e.message,"error");return false;}
  }

  // ✅ DÜZELTME: Eksik olan fonksiyon başlığı geri eklendi
  async function bolgeGuncelle(id,yeniBolgeler,yeniSure){
    try{
      const r=randevular.find(x=>x.id===id);
      // Çakışma kontrolü - süre uzadıysa
      if(yeniSure>(r?.sure||0)){
        const kapanisSaat=odaKapanisSaat(r.oda,r.tarih);
        if(timeToMin(r.saat)+yeniSure>kapanisSaat){
          showToast(`${r.oda==="alex"?"Alex":"Soprano"} odası ${minToTime(kapanisSaat)}'te kapanıyor — bu süre uzatması o saatten sonra bitiyor, uygulanamaz.`,"error");
          return;
        }
        const cakisma=cakismaVar(r.oda,r.tarih,r.saat,yeniSure,id,r.hasta);
        if(cakisma){
          if(cakisma.tip==="uyari"){
            if(!window.confirm(cakisma.mesaj)) return;
          } else {
            showToast(cakisma.mesaj,"error");return;
          }
        }
      }
      const now=nowTime();
      const yeniLog=[...(r?.log||[]),{saat:now,kullanici:kullaniciEtiket(),islem:`Bölge güncellendi: ${yeniBolgeler.join(", ")} (${yeniSure}dk)`}];
      await sbUpdate("randevular",id,{bolgeler:yeniBolgeler,sure:yeniSure,log:yeniLog});
      setRandevular(prev=>prev.map(x=>x.id!==id?x:{...x,bolgeler:yeniBolgeler,sure:yeniSure,log:yeniLog}));
      showToast("Bölgeler güncellendi!");
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function randevuTasi(randevu, yeniSaat){
    try{
      if(timeToMin(yeniSaat)+randevu.sure>odaKapanisSaat(randevu.oda,randevu.tarih)){showToast(`${randevu.oda==="alex"?"Alex":"Soprano"} odası ${minToTime(odaKapanisSaat(randevu.oda,randevu.tarih))}'te kapanıyor — bu saate taşınamaz.`,"error");return false;}
      const cakisma=cakismaVar(randevu.oda,randevu.tarih,yeniSaat,randevu.sure,randevu.id,randevu.hasta);
      if(cakisma){
        if(cakisma.tip==="uyari"){
          if(!window.confirm(cakisma.mesaj)) return false;
        } else {
          showToast(cakisma.mesaj,"error");return false;
        }
      }
      const now=nowTime();
      const yeniLog=[...(randevu.log||[]),{saat:now,kullanici:kullaniciEtiket(),islem:`Saat değiştirildi: ${randevu.saat} → ${yeniSaat}`}];
      await sbUpdate("randevular",randevu.id,{saat:yeniSaat,log:yeniLog});
      setRandevular(prev=>prev.map(r=>r.id===randevu.id?{...r,saat:yeniSaat,log:yeniLog}:r));
      showToast(`Randevu ${yeniSaat}'e taşındı.`);
      return true;
    } catch(e){showToast("Hata: "+e.message,"error");return false;}
  }

  async function randevuSil(id){
    const r=randevular.find(x=>x.id===id);
    try{
      if(r){
        const sl={sil_tarih:today(),sil_saat:nowTime(),kullanic:kullaniciEtiket(),hasta:r.hasta,oda:r.oda,randevu_tarih:r.tarih,randevu_saat:r.saat,bolgeler:r.bolgeler||[],sure:r.sure,durum:r.durum,odeme:r.odeme};
        const [ins]=await sbInsert("sil_log",sl);
        setSilLog(prev=>[{...sl,id:ins.id,silTarih:sl.sil_tarih,silSaat:sl.sil_saat,kullanic:sl.kullanic,randevuTarih:sl.randevu_tarih,randevuSaat:sl.randevu_saat},...prev]);
      }
      await sbDelete("randevular",id);
      setRandevular(prev=>prev.filter(x=>x.id!==id));
      setModal(null);showToast("Randevu silindi — log kaydedildi.");
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function blokEkle(yeniBloklar){
    try{
      const inserted=await Promise.all(yeniBloklar.map(b=>sbInsert("bloklar",{oda:b.oda,tarih:b.tarih,saat:b.saat,sure:b.sure,baslik:b.baslik}).then(r=>({...b,id:r[0].id}))));
      setBloklar(prev=>[...prev,...inserted]);
      showToast(`${inserted.length} blok eklendi.`);
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function blokSil(id){
    try{
      await sbDelete("bloklar",id);
      setBloklar(prev=>prev.filter(x=>x.id!==id));
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function hastaGuncelle(hasta,yeniAd,yeniTel,yeniCinsiyet,yeniHastaId){
    try{
      const normTel=telefonNormalize(yeniTel);
      const eskiAd=hasta.ad;
      const eskiHastaId=hasta.hasta_id;
      const hastaIdDegisti=yeniHastaId!==undefined&&yeniHastaId!==eskiHastaId;
      const guncelAlanlar={ad:yeniAd,tel:normTel,cinsiyet:yeniCinsiyet};
      if(hastaIdDegisti)guncelAlanlar.hasta_id=yeniHastaId;
      const hastaSonuc=await sbUpdate("hastalar",hasta.id,guncelAlanlar);
      if(!hastaSonuc||hastaSonuc.length===0){
        showToast("⚠️ Güncelleme veritabanına yazılamadı (0 satır etkilendi). RLS/yetki kısıtlaması olabilir — lütfen bana bildir.","error");
        return false;
      }
      setHastalar(prev=>prev.map(h=>h.id===hasta.id?{...h,...guncelAlanlar}:h));

      // Bu hastaya ait tüm randevu kayıtlarını güncelle: önce isimle, sonra (varsa) hasta_id ile — iki ayrı, basit istek
      const randevuAlanlar={hasta:yeniAd,tel:yeniTel,cinsiyet:yeniCinsiyet};
      if(hastaIdDegisti)randevuAlanlar.hasta_id=yeniHastaId;
      const guncellenenIdSeti=new Set();
      // 1) İsimle eşleşenler
      const r1=await fetch(`${SB_URL}/rest/v1/randevular?hasta=eq.${encodeURIComponent(eskiAd)}`,{
        method:"PATCH",
        headers:{...HDR(),"Prefer":"return=representation"},
        body:JSON.stringify(randevuAlanlar)
      });
      if(!r1.ok) throw new Error(await r1.text());
      (await r1.json()).forEach(g=>guncellenenIdSeti.add(g.id));
      // 2) hasta_id ile eşleşenler (varsa, isim eşleşmesinde yakalanmamış olabilecekleri de yakalar)
      if(eskiHastaId){
        const r2=await fetch(`${SB_URL}/rest/v1/randevular?hasta_id=eq.${encodeURIComponent(eskiHastaId)}`,{
          method:"PATCH",
          headers:{...HDR(),"Prefer":"return=representation"},
          body:JSON.stringify(randevuAlanlar)
        });
        if(!r2.ok) throw new Error(await r2.text());
        (await r2.json()).forEach(g=>guncellenenIdSeti.add(g.id));
      }
      setRandevular(prev=>prev.map(rr=>guncellenenIdSeti.has(rr.id)?{...rr,...randevuAlanlar}:rr));
      showToast(`Hasta bilgileri güncellendi${guncellenenIdSeti.size?` (${guncellenenIdSeti.size} randevu kaydı da güncellendi)`:""}.`);
      return true;
    }catch(e){showToast("Hata: "+e.message,"error");return false;}
  }

  async function hastaEkleDB(ad,tel,cinsiyet="Bayan",ilkKez=false,mukerrerOnay=false){
    try{
      const normTel=telefonNormalize(tel);
      const varMi=hastalar.find(h=>h.ad?.toLowerCase().trim()===ad.toLowerCase().trim());
      if(varMi){
        if(ilkKez&&!varMi.ilk_kez_epilasyon){
          try{await sbUpdate("hastalar",varMi.id,{ilk_kez_epilasyon:true});varMi.ilk_kez_epilasyon=true;}catch(e){}
        }
        return varMi;
      }
      const dbKontrol=await sbGet("hastalar",`ad=ilike.${encodeURIComponent(ad.trim())}`);
      if(dbKontrol.length>0){
        if(ilkKez&&!dbKontrol[0].ilk_kez_epilasyon){
          try{await sbUpdate("hastalar",dbKontrol[0].id,{ilk_kez_epilasyon:true});}catch(e){}
        }
        setHastalar(prev=>[...prev,...dbKontrol.filter(d=>!prev.some(p=>p.id===d.id))]);
        return dbKontrol[0];
      }
      // Mükerrer telefon kontrolü
      if(normTel.length===10&&!mukerrerOnay){
        const ayniTel=hastalar.find(h=>telefonNormalize(h.tel)===normTel);
        if(ayniTel){
          const devam=window.confirm(`⚠️ Bu numarayla kayıtlı hasta var:\n${ayniTel.ad} (${ayniTel.tel})\n\nMevcut kartı kullanmak için İptal'e, farklı kişi olarak yeni kart açmak için Tamam'a tıklayın.`);
          if(!devam) return ayniTel;
        }
      }
      const maxId=hastalar.reduce((max,h)=>{
        const n=parseInt(h.hasta_id||"0");
        return n>max?n:max;
      },0);
      const yeniId=String(maxId+1).padStart(4,"0");
      const [ins]=await sbInsert("hastalar",{ad,tel:normTel,cinsiyet,hasta_id:yeniId,ilk_kez_epilasyon:ilkKez});
      const yeni={id:ins.id,ad,tel:normTel,cinsiyet,hasta_id:yeniId,ilk_kez_epilasyon:ilkKez};
      setHastalar(prev=>[...prev,yeni]);
      return yeni;
    } catch(e){showToast("Hata: "+e.message,"error");return null;}
  }


  async function anketDurumGuncelle(id, durum){
    // durum: "onay_verildi" | "izin_vermedi" | "gonderildi"
    try{
      await sbUpdate("randevular",id,{anket_durum:durum});
      setRandevular(prev=>prev.map(r=>r.id===id?{...r,anket_durum:durum}:r));
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function anketGonder(randevu){
    try{
      const token=await anketOlustur(randevu);
      const link=`https://randevuuu.netlify.app/anket/${token}`;
      const ad=(randevu.hasta||"").split(" ")[0];
      const hitap=randevu.cinsiyet==="Bay"?`Merhabalar ${ad} Bey,`:randevu.cinsiyet==="Bayan"?`Merhabalar ${ad} Hanım,`:`Merhaba Sayın ${randevu.hasta||""},`;
      const msg=`${hitap}\nDr. Duygu Coşkun Özbakır Kliniği olarak hizmet kalitemizi artırmak için görüşlerinize ihtiyaç duyuyoruz.\nSizin için hazırladığımız kısa anketi doldurmak ister misiniz?\nAnket Bağlantısı:\n${link}\nAnketimiz yalnızca birkaç dakikanızı alacak ve yanıtlarınız hizmet kalitemizi geliştirmek amacıyla değerlendirilecektir.\nKatkınız için şimdiden teşekkür ederiz.\nDr. Duygu Coşkun Özbakır Kliniği`;
      const ntel=telefonNormalize(randevu.tel);
      if(ntel.length===10){
        window.open(`https://wa.me/90${ntel}?text=${encodeURIComponent(msg)}`,"_blank");
        await anketDurumGuncelle(randevu.id,"gonderildi");
        showToast("Anket gönderildi!");
      } else {
        showToast("Bu hastanın telefon numarası kayıtlı değil!","error");
      }
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function beklemeyeEkle(veri){
    try{
      const sbData={ad:veri.ad,tel:telefonNormalize(veri.tel),oda:veri.oda,bolgeler:veri.bolgeler||[],tercih_tarih:veri.tercihTarih||null,tercih_saat:veri.tercihSaat||null,notlar:veri.notlar||"",durum:"bekliyor",kayit_tarih:today(),kayit_saat:nowTime()};
      const [ins]=await sbInsert("bekleme",sbData);
      setBekleme(prev=>[{...sbData,id:ins.id,tercihTarih:sbData.tercih_tarih,tercihSaat:sbData.tercih_saat,kayitTarih:sbData.kayit_tarih,kayitSaat:sbData.kayit_saat},...prev]);
      showToast("Bekleme listesine eklendi.");
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function beklemeSil(id){
    try{
      await sbDelete("bekleme",id);
      setBekleme(prev=>prev.filter(b=>b.id!==id));
      showToast("Silindi.");
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function beklemeNotGuncelle(id,yeniNot){
    try{
      await sbUpdate("bekleme",id,{notlar:yeniNot});
      setBekleme(prev=>prev.map(b=>b.id===id?{...b,notlar:yeniNot}:b));
      showToast("Not güncellendi.");
    } catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function beklemeyiRandevuyaCevir(b){
    setModal({tip:"yeni",data:{oda:b.oda||"alex",hasta:b.ad,hastaId:null,tarih:seciliTarih,saat:b.tercihSaat||b.tercih_saat||"09:00",bolgeler:b.bolgeler||[]},beklemdeId:b.id});
  }

  async function beklemeRandevuAlindi(id){
    try{
      await sbUpdate("bekleme",id,{durum:"randevuAlindi"});
      setBekleme(prev=>prev.map(b=>b.id===id?{...b,durum:"randevuAlindi"}:b));
    } catch(e){}
  }

  function rolDegistir(yeniRol){
    setAktifRol(yeniRol);
    try{
      setYoneticiKilit(window.localStorage.getItem("kl_yonetici_onay")!=="1");
      setDashboardKilit(window.localStorage.getItem("kl_dashboard_onay")!=="1");
    }catch{setYoneticiKilit(true);setDashboardKilit(false);}
    setAktifSekme("takvim");
  }

  const beklemeSayisi=bekleme.filter(b=>b.durum==="bekliyor").length;
  const bildirimSayisi=randevular.filter(r=>r.tarih<=today()&&r.tarih>=BILDIRIM_TAKIP_BASLANGIC&&!(r.log||[]).some(l=>l.islem?.includes("Durum:"))&&bildirimGorunurMu(r,aktifRol)).length;
  const [anketYollaAcik,setAnketYollaAcik]=useState(false);
  const [googleLinkAcik,setGoogleLinkAcik]=useState(false);
  const anketYollaBaslangic=sonIsGunuTarihi(4);
  const GOOGLE_LINK_MSG="https://g.page/r/CaLNk0c8C9CmEBM/review";
  const googleLinkBaslangic=addDays(today(),-10);
  const googleLinkListesi=(()=>{
    const adaylar=randevular.filter(r=>r.tarih>=googleLinkBaslangic&&r.tarih<=today()&&r.durum!=="Gelmedi"&&r.durum!=="İptal");
    const map=new Map();
    adaylar.forEach(r=>{const k=r.hasta?.toLowerCase().trim();if(!map.has(k))map.set(k,r);});
    return[...map.values()].sort((a,b)=>b.tarih.localeCompare(a.tarih));
  })();
  async function googleLinkGonderMain(r){
    const ad=(r.hasta||"").split(" ")[0];
    const hitap=r.cinsiyet==="Bay"?"Merhabalar "+ad+" Bey,":r.cinsiyet==="Bayan"?"Merhabalar "+ad+" Hanım,":"Merhaba Sayın "+(r.hasta||"değerli hastamız")+",";
    const msg=hitap+"\nKliniğimize verdiğiniz destek için teşekkür ederiz. Google'da yorum bırakarak diğer hastalarımıza da yardımcı olabilir ve bize destek verebilirsiniz.\nGoogle Yorum Butonu:\n"+GOOGLE_LINK_MSG;
    const ntel=telefonNormalize(r.tel);
    window.open("https://wa.me/90"+ntel+"?text="+encodeURIComponent(msg),"_blank");
    try{
      await sbUpdate("randevular",r.id,{google_link_gonderildi:true});
      setRandevular(prev=>prev.map(x=>x.id===r.id?{...x,google_link_gonderildi:true}:x));
    }catch(e){console.error("Google link güncelleme hatası",e);}
  }
  const anketGonderilmemis=(()=>{
    const ikiAyOncesi=addDays(today(),-60);
    // Son 2 ay içinde bu hastaya (adı ne olursa olsun, hangi randevusundan olursa olsun) zaten anket gönderilmiş mi?
    const yakinZamandaGonderilenHastalar=new Set(
      randevular.filter(r=>r.tarih>=ikiAyOncesi&&r.anket_durum==="gonderildi").map(r=>r.hasta?.toLowerCase().trim())
    );
    const saatiGecti5=r=>(Date.now()-new Date(`${r.tarih}T${r.saat}:00`).getTime())/(1000*60*60)>=5;
    const adaylar=randevular.filter(r=>
      r.tarih>=anketYollaBaslangic&&
      saatiGecti5(r)&&
      r.anket_durum!=="gonderildi"&&
      r.durum!=="Gelmedi"&&
      !r.google_link_gonderildi&&
      !yakinZamandaGonderilenHastalar.has(r.hasta?.toLowerCase().trim())
    );
    // Aynı hasta (örn. bir gün Alex, ertesi gün Soprano) birden fazla kez çıkmasın — en erken randevusunu göster
    const map=new Map();
    adaylar.forEach(r=>{
      const k=r.hasta?.toLowerCase().trim();
      if(!map.has(k)||r.tarih<map.get(k).tarih)map.set(k,r);
    });
    return[...map.values()].sort((a,b)=>a.tarih.localeCompare(b.tarih)||(a.saat||"").localeCompare(b.saat||""));
  })();
  const gunIciSayisi=gunIciLog.filter(g=>(g.degTarih||g.deg_tarih)===today()).length;

  // Giriş yapılmamışsa login ekranı
  if(!aktifKullanici) return <GirisEkrani onGiris={kullaniciGiris}/>;
  const aktifLoginName=aktifKullanici.login_name||"";

  if(yukleniyor) return(
    <div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'DM Sans',system-ui,sans-serif",background:"#f5f4f1"}}>
      <div style={{textAlign:"center"}}>
        <div style={{fontSize:32,marginBottom:12}}>⏳</div>
        <div style={{fontSize:16,fontWeight:500,color:"#555"}}>Veriler yükleniyor...</div>
        <div style={{fontSize:13,color:"#aaa",marginTop:4}}>Supabase bağlantısı kuruluyor</div>
      </div>
    </div>
  );

  return(
    <div style={{minHeight:"100vh",background:"#f5f4f1",fontFamily:"'DM Sans',system-ui,sans-serif",overflowX:"hidden",maxWidth:"100vw"}}>
      <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;400;500;600&display=swap" rel="stylesheet"/>
      <header style={{background:"#1a1a2e",color:"#fff",padding:"0 1.5rem"}}>
        <div style={{maxWidth:1200,margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"space-between",height:56}}>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <div style={{width:28,height:28,background:"linear-gradient(135deg,#a78bfa,#60a5fa)",borderRadius:8}}/>
            <span style={{fontWeight:600,fontSize:15}}>LazerKlinik</span>
            <span style={{opacity:0.3,fontSize:13,marginLeft:4}}>Randevu Sistemi</span>
          </div>
          <div style={{display:"flex",alignItems:"center",gap:12}}>
            <div style={{textAlign:"right"}}>
              <div style={{fontSize:13,fontWeight:600,color:"#fff",textTransform:"capitalize"}}>{aktifLoginName}</div>
              <div style={{fontSize:11,color:"rgba(255,255,255,0.5)"}}>{ROLLER[aktifRol]||aktifRol}</div>
            </div>
            <button onClick={async()=>{
              const yeniSifre=window.prompt("Yeni şifrenizi girin (en az 6 karakter):");
              if(!yeniSifre||yeniSifre.length<6){if(yeniSifre!==null)alert("Şifre en az 6 karakter olmalı!");return;}
              const tekrar=window.prompt("Şifreyi tekrar girin:");
              if(yeniSifre!==tekrar){alert("Şifreler eşleşmiyor!");return;}
              try{
                const r=await fetch(SB_URL+"/auth/v1/user",{
                  method:"PUT",
                  headers:{"Content-Type":"application/json","apikey":SB_KEY,"Authorization":"Bearer "+(aktifKullanici?.token||"")},
                  body:JSON.stringify({password:yeniSifre})
                });
                if(r.ok){alert("Şifreniz başarıyla değiştirildi!");}
                else{alert("Şifre değiştirilemedi. Tekrar giriş yapıp deneyin.");}
              }catch(e){alert("Hata: "+e.message);}
            }} style={{background:"rgba(255,255,255,0.1)",border:"1px solid rgba(255,255,255,0.2)",color:"#fff",borderRadius:8,padding:"6px 14px",fontSize:12,cursor:"pointer",fontFamily:"inherit"}}>🔑 Şifre</button>
            <button onClick={cikisYap} style={{background:"rgba(255,255,255,0.1)",border:"1px solid rgba(255,255,255,0.2)",color:"#fff",borderRadius:8,padding:"6px 14px",fontSize:12,cursor:"pointer",fontFamily:"inherit"}}>Çıkış</button>
          </div>
        </div>
      </header>
      <nav style={{background:"#fff",borderBottom:"1px solid #e8e6e0",padding:"0 1.5rem"}}>
        <div style={{maxWidth:1200,margin:"0 auto",display:"flex",flexWrap:"wrap"}}>
          {[["takvim","📅 Takvim",0],...(aktifRol!=="sekreter"?[["bildirimler","🔔 Bildirimler",bildirimSayisi]]:[]),["bekleyen","🧍 Bekleyen Hasta",0],["hastalar","👤 Hastalar",0],["bekleme","⏳ Bekleme",beklemeSayisi],
            ...(aktifRol==="yonetici"||aktifRol==="sorumlu"?[["rapor","📊 Rapor",0]]:[]),
            ...(aktifRol==="yonetici"?[["log","📋 Log",gunIciSayisi]]:[]),
            ...(aktifRol==="yonetici"||aktifRol==="sorumlu"?[["epilasyon_log","📋 Epilasyon Kartı Log",0]]:[]),
            ["anket_sonuc","📊 Anket Sonuçları",0],
            ["alex_program","📋 Alex Program",0],
            ["dashboard","📅 Boş Randevular",0]]
            .map(([k,l,badge])=>(
            <button key={k} onClick={()=>{
              if((k==="log"||k==="rapor"||k==="epilasyon_log")&&yoneticiKilit){setSifreModal(k);}
              else if(k==="anket_sonuc"&&yoneticiKilit&&aktifRol!=="sekreter"){setSifreModal(k);}
              else setAktifSekme(k);
            }} style={{padding:"12px 16px",background:"none",border:"none",borderBottom:aktifSekme===k?"2px solid #6366f1":"2px solid transparent",color:aktifSekme===k?"#6366f1":"#666",fontWeight:aktifSekme===k?600:400,fontSize:14,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:6}}>
              {l}{(k==="rapor"||k==="log"||k==="epilasyon_log"||(k==="anket_sonuc"&&aktifRol!=="sekreter"))&&yoneticiKilit&&<span style={{fontSize:11,opacity:0.5}}>🔒</span>}{badge>0&&<span style={{background:"#ef4444",color:"#fff",fontSize:11,fontWeight:700,padding:"1px 6px",borderRadius:20}}>{badge}</span>}
            </button>
          ))}
          <button onClick={()=>setAnketYollaAcik(true)} style={{padding:"12px 16px",background:"none",border:"none",color:anketGonderilmemis.length>0?"#ea580c":"#666",fontWeight:400,fontSize:14,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:6}}>
            📤 Anket Yolla{anketGonderilmemis.length>0&&<span style={{background:"#ea580c",color:"#fff",fontSize:11,fontWeight:700,padding:"1px 6px",borderRadius:20}}>{anketGonderilmemis.length}</span>}
          </button>
          <button onClick={()=>setGoogleLinkAcik(true)} style={{padding:"12px 16px",background:"none",border:"none",color:"#4285f4",fontWeight:400,fontSize:14,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:6}}>
            ⭐ Google Link Gönder
          </button>
        </div>
        {(aktifRol==="sekreter"||aktifRol==="personel")&&(
          <div style={{maxWidth:1200,margin:"0 auto",display:"flex",borderTop:"1px solid #f0f0ec"}}>
            <button onClick={()=>setAktifSekme("gelmeyenler")} style={{padding:"10px 16px",background:"none",border:"none",borderBottom:aktifSekme==="gelmeyenler"?"2px solid #6366f1":"2px solid transparent",color:aktifSekme==="gelmeyenler"?"#6366f1":"#666",fontWeight:aktifSekme==="gelmeyenler"?600:400,fontSize:13,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:6}}>🚫 Gelmeyenler</button>
          </div>
        )}
        {(aktifRol!=="sekreter"&&aktifRol!=="personel")&&(
          <div style={{maxWidth:1200,margin:"0 auto",display:"flex",borderTop:"1px solid #f0f0ec"}}>
            <button onClick={()=>setAktifSekme("gelmeyenler")} style={{padding:"10px 16px",background:"none",border:"none",borderBottom:aktifSekme==="gelmeyenler"?"2px solid #6366f1":"2px solid transparent",color:aktifSekme==="gelmeyenler"?"#6366f1":"#666",fontWeight:aktifSekme==="gelmeyenler"?600:400,fontSize:13,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:6}}>🚫 Gelmeyenler</button>
          </div>
        )}
      </nav>
      <div style={{maxWidth:1200,margin:"0 auto",padding:"1.25rem 1.5rem"}}>
        {aktifSekme==="takvim"&&<TakvimSekme hastalar={hastalar} seciliTarih={seciliTarih} setSeciliTarih={setSeciliTarih} alexR={alexR} sopR={sopR} gunB={gunB} bloklar={bloklar} blokEkle={blokEkle} blokSil={blokSil} randevular={randevular} aktifRol={aktifRol} onYeniRandevu={(oda,saat)=>setModal({tip:"yeni",data:{oda,saat,tarih:seciliTarih}})} onRandevuTikla={r=>setModal({tip:"detay",data:r})} onRandevuDuzenle={r=>setModal({tip:"duzenle",data:r})} onRandevuTasi={randevuTasi} showToast={showToast} epilasyonDurum={epilasyonDurum}/>}
        {aktifSekme==="bildirimler"&&<BildirimlerSekme randevular={randevular} hastalar={hastalar} aktifRol={aktifRol} onRandevuTikla={r=>setModal({tip:"detay",data:r})} onEpilasyonAc={(hasta,randevu)=>setEpilasyonModal({hasta,randevu})}/>}
        {aktifSekme==="bekleyen"&&<BekleyenHastaSekme randevular={randevular} aktifRol={aktifRol} aktifKullanici={aktifKullanici} showToast={showToast}/>}
        {aktifSekme==="hastalar"&&<HastalarSekme hastalar={hastalar} hastaEkleDB={hastaEkleDB} hastaGuncelle={hastaGuncelle} aktifRol={aktifRol} showToast={showToast} randevular={randevular} silLog={silLog} onRandevuDuzenle={r=>setModal({tip:"duzenle",data:r})} onRandevuSil={randevuSil} onEpilasyonAc={(hasta)=>setEpilasyonModal({hasta,randevu:null})}/>}
        {aktifSekme==="bekleme"&&<BeklemeListesi bekleme={bekleme} aktifRol={aktifRol} showToast={showToast} onRandevuyaCevir={beklemeyiRandevuyaCevir} onSil={beklemeSil} onEkle={beklemeyeEkle} onNotGuncelle={beklemeNotGuncelle}/>}
        {aktifSekme==="rapor"&&<RaporSekme seciliTarih={seciliTarih} randevular={randevular} aktifRol={aktifRol}/>}
        {aktifSekme==="anket_sonuc"&&<AnketSonucSekme aktifRol={aktifRol}/>}
        {aktifSekme==="alex_program"&&<AlexProgramSekme aktifRol={aktifRol}/>}
        {aktifSekme==="gelmeyenler"&&<GelmeyenlerSekme randevular={randevular} aktifRol={aktifRol} onDurumGuncelle={durumGuncelle}/>}
        {aktifSekme==="dashboard"&&<DashboardSekme randevular={randevular} bloklar={bloklar} bekleme={bekleme} setSeciliTarih={(t)=>{setSeciliTarih(t);}} setAktifSekme={setAktifSekme} onYeniRandevu={(oda,saat,tarih)=>{setSeciliTarih(tarih);setAktifSekme("takvim");setTimeout(()=>setModal({tip:"yeni",data:{oda,saat,tarih}}),50);}}/>}
        {aktifSekme==="log"&&aktifRol==="yonetici"&&<LogSekme randevular={randevular} silLog={silLog} gunIciLog={gunIciLog}/>}
        {aktifSekme==="epilasyon_log"&&(aktifRol==="yonetici"||aktifRol==="sorumlu")&&<EpilasyonLogSekme/>}
      </div>
      {modal&&(
        <ModalWrapper onClose={()=>setModal(null)}>
          {modal.tip==="yeni"&&<RandevuForm basData={modal.data} hastalar={hastalar} hastaEkleDB={hastaEkleDB} aktifRol={aktifRol} onKaydet={async(data)=>{const ok=await randevuKaydet(data);if(ok&&modal.beklemdeId)await beklemeRandevuAlindi(modal.beklemdeId);}} onIptal={()=>setModal(null)}/>}
          {modal.tip==="detay"&&<RandevuDetay randevu={modal.data} hastalar={hastalar} randevular={randevular} aktifRol={aktifRol} onDuzenle={()=>setModal({tip:"duzenle",data:modal.data})} onDurumGuncelle={durumGuncelle} onKapat={()=>setModal(null)} onSil={randevuSil} onHastaDuzenle={randevuHastaBilgisiDuzenle} onAnketDurum={anketDurumGuncelle} onAnketGonder={anketGonder} onBolgeGuncelle={bolgeGuncelle} onEpilasyonAc={(hasta,randevu)=>setEpilasyonModal({hasta,randevu})} onSonlandirKasa={sonlandirVeKasayaGonder} showToast={showToast}/>}
          {modal.tip==="duzenle"&&<RandevuForm basData={modal.data} hastalar={hastalar} hastaEkleDB={hastaEkleDB} aktifRol={aktifRol} onKaydet={randevuKaydet} onIptal={()=>setModal(null)} duzenleme/>}
        </ModalWrapper>
      )}
      {epilasyonModal&&(
        <ModalWrapper onClose={()=>setEpilasyonModal(null)}>
          <EpilasyonKart hasta={epilasyonModal.hasta} randevu={epilasyonModal.randevu} aktifKullanici={aktifKullanici} aktifRol={aktifRol} onKapat={()=>setEpilasyonModal(null)} onKasayaGonder={sonlandirVeKasayaGonder} showToast={showToast}/>
        </ModalWrapper>
      )}
      {anketYollaAcik&&(
        <ModalWrapper onClose={()=>setAnketYollaAcik(false)}>
          <div>
            <h2 style={{fontSize:16,fontWeight:600,marginBottom:4}}>📤 Anket Yolla — Geçmiş Günler</h2>
            <div style={{fontSize:12,color:"#888",marginBottom:14}}>Son 4 iş günü içinde ({anketYollaBaslangic} ve sonrası), anketi henüz gönderilmemiş hastalar (Gelmedi hariç).</div>
            {anketGonderilmemis.length===0?(
              <div style={{padding:24,textAlign:"center",color:"#aaa",fontSize:13}}>Hepsine gönderilmiş 👍</div>
            ):(
              <div style={{maxHeight:400,overflowY:"auto",border:"1px solid #e8e6e0",borderRadius:10}}>
                {anketGonderilmemis.map((r,i)=>(
                  <div key={r.id} style={{padding:"10px 14px",borderBottom:i<anketGonderilmemis.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
                    <div>
                      <div style={{fontWeight:600,fontSize:13}}>{r.hasta}</div>
                      <div style={{fontSize:12,color:"#888"}}>{r.tarih} · {r.oda==="alex"?"Alex":"Soprano"}{!r.tel&&<span style={{color:"#dc2626",marginLeft:6}}>telefon yok</span>}</div>
                    </div>
                    <button onClick={()=>anketGonder(r)} disabled={!r.tel} style={{...btnPrimary,fontSize:12,padding:"6px 14px",background:r.tel?"#25d366":"#ccc",cursor:r.tel?"pointer":"not-allowed",flexShrink:0}}>📱 Gönder</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </ModalWrapper>
      )}
      {googleLinkAcik&&(
        <ModalWrapper onClose={()=>setGoogleLinkAcik(false)}>
          <div>
            <h2 style={{fontSize:16,fontWeight:600,marginBottom:4}}>⭐ Google Link Gönder</h2>
            <div style={{fontSize:12,color:"#888",marginBottom:14}}>Son 10 gün içinde gelen hastalar. WhatsApp ile Google yorum linki gönderin.</div>
            {googleLinkListesi.length===0?(
              <div style={{padding:24,textAlign:"center",color:"#aaa",fontSize:13}}>Son 10 günde randevu yok.</div>
            ):(
              <div style={{maxHeight:400,overflowY:"auto",border:"1px solid #e8e6e0",borderRadius:10}}>
                {googleLinkListesi.map((r,i)=>(
                  <div key={r.id} style={{padding:"10px 14px",borderBottom:i<googleLinkListesi.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
                    <div>
                      <div style={{fontWeight:600,fontSize:13}}>{r.hasta}</div>
                      <div style={{fontSize:12,color:"#888"}}>{r.tarih} · {r.oda==="alex"?"Alex":"Soprano"}{!r.tel&&<span style={{color:"#dc2626",marginLeft:6}}>telefon yok</span>}</div>
                    </div>
                    {r.google_link_gonderildi?(
                      <span style={{fontSize:12,color:"#16a34a",fontWeight:600,flexShrink:0}}>✅ Gönderildi</span>
                    ):(
                      <button onClick={()=>googleLinkGonderMain(r)} disabled={!r.tel} style={{...btnPrimary,fontSize:12,padding:"6px 14px",background:r.tel?"#4285f4":"#ccc",cursor:r.tel?"pointer":"not-allowed",flexShrink:0,display:"flex",alignItems:"center",gap:4}}>💬 WhatsApp</button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </ModalWrapper>
      )}
      {sifreModal&&<SifreModal hedef={sifreModal} aktifRol={aktifRol} onBasari={()=>{
        if(sifreModal==="dashboard"){setDashboardKilit(true);try{window.localStorage.setItem("kl_dashboard_onay","1");}catch{}}
        else{setYoneticiKilit(false);try{window.localStorage.setItem("kl_yonetici_onay","1");}catch{}}
        setAktifSekme(sifreModal);setSifreModal(null);
      }} onKapat={()=>setSifreModal(null)}/>}
      {yeniSurum&&<div onClick={()=>window.location.reload()} style={{position:"fixed",top:0,left:0,right:0,zIndex:10000,background:"#4338ca",color:"#fff",padding:"10px 16px",fontSize:14,fontWeight:600,textAlign:"center",cursor:"pointer",boxShadow:"0 2px 10px rgba(0,0,0,0.2)"}}>🔄 Sistemin yeni sürümü yüklendi — güncellemek için dokunun</div>}
      {toast&&<div style={{position:"fixed",bottom:24,right:24,background:toast.type==="error"?"#dc2626":"#16a34a",color:"#fff",padding:"12px 18px",borderRadius:10,fontSize:14,fontWeight:500,zIndex:9999,boxShadow:"0 4px 20px rgba(0,0,0,0.2)",maxWidth:340}}>{toast.msg}</div>}
    </div>
  );
}

// ── TAKVİM ───────────────────────────────────────────────────────────────────
function TakvimSekme({hastalar=[],seciliTarih,setSeciliTarih,alexR,sopR,gunB,bloklar,blokEkle,blokSil,randevular,aktifRol,onYeniRandevu,onRandevuTikla,showToast,onRandevuDuzenle,onRandevuTasi,epilasyonDurum}){
  const [bosPanel,setBosPanel]=useState(false);
  const [blokPanel,setBlokPanel]=useState(false);
  const [hastaAraPanel,setHastaAraPanel]=useState(false);
  const [drYokPanel,setDrYokPanel]=useState(false);
  const [aktifOda,setAktifOda]=useState("alex");
  const [mobil,setMobil]=useState(typeof window!=="undefined"&&window.matchMedia("(max-width: 680px)").matches);
  useEffect(()=>{
    if(typeof window==="undefined")return;
    const mq=window.matchMedia("(max-width: 680px)");
    const fn=()=>setMobil(mq.matches);
    fn();
    mq.addEventListener?mq.addEventListener("change",fn):mq.addListener(fn);
    return()=>{mq.removeEventListener?mq.removeEventListener("change",fn):mq.removeListener(fn);};
  },[]);
  const [kasaPanel,setKasaPanel]=useState(false);
  const [kasaSifre,setKasaSifre]=useState(false);
  const [kumePopup,setKumePopup]=useState(null);
  function prevDay(){setSeciliTarih(addDays(seciliTarih,-1));}
  function nextDay(){setSeciliTarih(addDays(seciliTarih,1));}
  const START=odaBaslangicSaat(seciliTarih),END=20*60,TOTAL=END-START;
  const STRIP_H=320;

  function ayniHastaBirlestir(liste){
    // Aynı hastanın aynı zaman aralığına denk gelen farklı işlem (bölge) kayıtlarını
    // tek bir görsel karta birleştirir (örn. "Aslı Sıla - Yarım Kol" ve "Aslı Sıla - T.Bacak" aynı saatte ise)
    const items=liste.map(r=>({r,b:timeToMin(r.saat),e:timeToMin(r.saat)+r.sure}));
    const n=items.length,used=new Array(n).fill(false),gruplar=[];
    for(let i=0;i<n;i++){
      if(used[i])continue;
      let grup=[items[i]];used[i]=true;
      let genisledi=true;
      while(genisledi){
        genisledi=false;
        for(let j=0;j<n;j++){
          if(used[j])continue;
          const aday=items[j];
          const cakisiyor=grup.some(g=>g.r.hasta===aday.r.hasta&&aday.b<g.e&&aday.e>g.b);
          if(cakisiyor){grup.push(aday);used[j]=true;genisledi=true;}
        }
      }
      const b=Math.min(...grup.map(g=>g.b)),e=Math.max(...grup.map(g=>g.e));
      const ilk=grup[0].r;
      const bolgelerSeti=[...new Set(grup.flatMap(g=>g.r.bolgeler||[]))];
      gruplar.push({
        id:grup.map(g=>g.r.id).join("-"),
        hasta:ilk.hasta,oda:ilk.oda,
        saat:minToTime(b),sure:e-b,
        bolgeler:bolgelerSeti,
        tel:ilk.tel,
        durum:grup.length===1?ilk.durum:(grup.some(g=>g.r.durum==="Gelmedi")?"Gelmedi":ilk.durum),
        odeme:grup.length===1?ilk.odeme:undefined,
        list:grup.map(g=>g.r).sort((x,y)=>timeToMin(x.saat)-timeToMin(y.saat))
      });
    }
    return gruplar;
  }
  function bosluklariBul(randevular,bloklar,bitisSaat){
    const meşgul=[...randevular.map(r=>({b:timeToMin(r.saat),e:timeToMin(r.saat)+r.sure})),...bloklar.map(b=>({b:timeToMin(b.saat),e:timeToMin(b.saat)+b.sure}))].sort((a,b)=>a.b-b.b);
    const bosluklar=[];
    let imlec=START;
    meşgul.forEach(m=>{
      if(m.b>imlec) bosluklar.push({b:imlec,e:m.b});
      imlec=Math.max(imlec,m.e);
    });
    if(imlec<bitisSaat) bosluklar.push({b:imlec,e:bitisSaat});
    return bosluklar.filter(bo=>bo.e-bo.b>0);
  }
  function drYokAraligi(oda){
    return bloklar.filter(b=>b.oda===oda&&b.tarih===seciliTarih&&b.baslik==="DR_YOK")
      .map(b=>`${b.saat}-${minToTime(timeToMin(b.saat)+b.sure)}`)
      .join(", ");
  }
  function digerOdaDurumu(saat,digerOda){
    const digerRandevular=digerOda==="alex"?alexR:sopR;
    const digerBloklar=gunB.filter(b=>b.oda===digerOda&&b.baslik!=="DR_YOK");
    const dakika=timeToMin(saat);
    const doluRandevu=digerRandevular.find(r=>{const b=timeToMin(r.saat),e=b+r.sure;return dakika>=b&&dakika<e;});
    if(doluRandevu)return{durum:"dolu",metin:doluRandevu.hasta};
    const doluBlok=digerBloklar.find(b=>{const bb=timeToMin(b.saat),be=bb+b.sure;return dakika>=bb&&dakika<be;});
    if(doluBlok)return{durum:"blok",metin:doluBlok.baslik};
    return{durum:"bos"};
  }
  function renderOda(randevular,bloklar,odaId){
    const pazarMi=new Date(seciliTarih+"T00:00:00").getDay()===0;
    const bitisSaat=odaKapanisSaat(odaId,seciliTarih);
    const odaTotal=bitisSaat-START;
    const gercekBloklar=bloklar.filter(b=>b.baslik!=="DR_YOK");
    const birlesik=ayniHastaBirlestir(randevular);
    const bosluklar=bosluklariBul(randevular,gercekBloklar,bitisSaat);
    const renkOda=odaId==="alex"?"#2d6a35":"#5b3fa0";

    // Tek zaman çizelgesi: randevular + bloklar + boşluklar, hepsi saate göre sıralı (Dr. Yok dahil değil — sadece bilgilendirme amaçlı ayrı gösteriliyor)
    const satirlar=[
      ...birlesik.map(u=>({tip:"randevu",b:timeToMin(u.saat),e:timeToMin(u.saat)+u.sure,veri:u})),
      ...gercekBloklar.map(b=>({tip:"blok",b:timeToMin(b.saat),e:timeToMin(b.saat)+b.sure,veri:b})),
      ...bosluklar.map(bo=>({tip:"bosluk",b:bo.b,e:bo.e,veri:bo})),
    ].sort((a,b)=>a.b-b.b||a.e-b.e);

    const toplamMesgul=satirlar.filter(s=>s.tip!=="bosluk").reduce((s,x)=>s+(x.e-x.b),0);
    const doluluk=Math.round((toplamMesgul/odaTotal)*100);

    return(
      <div>
        {pazarMi?(
          <div style={{fontSize:12,color:"#555",background:"#f2f1ec",border:"1px solid #ddd",borderRadius:8,padding:"7px 12px",marginBottom:10,fontWeight:600}}>
            🌙 Pazar günleri kapalıyız — çalışmıyoruz
          </div>
        ):(
          <div style={{fontSize:11,color:"#888",background:"#fff",border:"1px solid #eee",borderRadius:8,padding:"5px 10px",marginBottom:8,display:"inline-block"}}>
            Bugün: <b style={{color:renkOda}}>%{doluluk} dolu</b> ({Math.floor(toplamMesgul/60)}s {toplamMesgul%60}dk dolu / <b style={{fontSize:13,color:"#333"}}>{Math.floor((odaTotal-toplamMesgul)/60)}s {(odaTotal-toplamMesgul)%60}dk boş</b>)
          </div>
        )}
        <div style={{display:"flex",gap:10}}>
          {/* Doluluk şeridi: orantılı, sadece renk */}
          <div style={{width:14,borderRadius:7,overflow:"hidden",background:"#e9e7e1",display:"flex",flexDirection:"column",height:STRIP_H,flexShrink:0}}>
            {satirlar.map((s,i)=>{
              const sure=s.e-s.b;
              let bg="#e9e7e1",baslik=`${minToTime(s.b)}-${minToTime(s.e)} boş`;
              if(s.tip==="randevu"){bg=renkOda;baslik=`${minToTime(s.b)}-${minToTime(s.e)} ${s.veri.hasta}`;}
              else if(s.tip==="blok"){bg="#888";baslik=`${minToTime(s.b)}-${minToTime(s.e)} ${s.veri.baslik}`;}
              return <div key={i} title={baslik} style={{flexGrow:sure,flexBasis:0,minHeight:sure>0?1:0,background:bg,borderBottom:"1px solid #fff"}}/>;
            })}
          </div>
          {/* Liste */}
          <div style={{flex:1,minWidth:0}}>
            {satirlar.map((s,i)=>{
              if(s.tip==="bosluk"){
                if(pazarMi){
                  return(
                    <div key={"bo"+i} style={{display:"flex",alignItems:"center",gap:8,padding:"3px 2px",marginBottom:5,color:"#aaa",fontSize:11}}>
                      <div style={{width:42,flexShrink:0}}/>
                      <div style={{flex:1,borderTop:"1px solid #e5e3de"}}/>
                      <div>kapalı</div>
                      <div style={{flex:1,borderTop:"1px solid #e5e3de"}}/>
                    </div>
                  );
                }
                const bosSure=s.e-s.b;
                const uzunMu=bosSure>=60;
                return(
                  <div key={"bo"+i} onClick={()=>onYeniRandevu(odaId,minToTime(s.b))} style={{display:"flex",alignItems:"center",gap:8,padding:"6px 10px",marginBottom:5,borderRadius:6,background:"#fff8dc",cursor:"pointer"}}>
                    <div style={{fontSize:11,fontWeight:800,color:"#8a6d1f",width:42,flexShrink:0}}>{minToTime(s.b)}</div>
                    <span style={{display:"inline-flex",gap:2,flexShrink:0}}>
                      {Array.from({length:dilimSayisiBosluk(bosSure)}).map((_,di)=>(
                        <span key={di} style={{width:5,height:11,background:"#000",opacity:0.55,borderRadius:1}}/>
                      ))}
                    </span>
                    <div style={{color:"#000",fontWeight:700,fontSize:11,flex:1}}>{uzunMu?`★★ ${bosSure}dk boş ★★`:`${bosSure}dk boş`}</div>
                    {(()=>{
                      if(mobil)return null;
                      const digerOda=odaId==="alex"?"soprano":"alex";
                      const kisaAd=odaId==="alex"?"Sop":"Alex";
                      const dd=digerOdaDurumu(minToTime(s.b),digerOda);
                      const doluMu=dd.durum!=="bos";
                      if(!doluMu)return null;
                      return(
                        <span style={{background:"#dc2626",color:"#fff",fontSize:9,fontWeight:700,padding:"3px 8px",borderRadius:999,flexShrink:0,whiteSpace:"nowrap"}} title={`${kisaAd} — ${minToTime(s.b)}: ${dd.metin}`}>
                          {kisaAd} D
                        </span>
                      );
                    })()}
                  </div>
                );
              }
              if(s.tip==="blok"){
                return(
                  <div key={"bl"+i} onClick={()=>{if(window.confirm(`"${s.veri.baslik}" bloğunu sil?`))blokSil(s.veri.id);}} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",marginBottom:5,borderRadius:8,background:"repeating-linear-gradient(45deg,#888,#888 4px,#aaa 4px,#aaa 8px)",border:"1px solid #666",cursor:"pointer"}}>
                    <div style={{fontSize:11,fontWeight:800,color:"#fff",width:42,flexShrink:0}}>{minToTime(s.b)}</div>
                    <div style={{fontSize:12,fontWeight:600,color:"#fff"}}>🔒 {s.veri.baslik} ({s.e-s.b}dk)</div>
                  </div>
                );
              }
              const u=s.veri;
              const renk=islemRenk(u.bolgeler,u.oda,u.durum);
              const gecikti1_5Saat=r=>(Date.now()-randevuBitisMs(r))/(1000*60*60)>=1.5;
              const gunSonuGecti=r=>{
                if(r.tarih<today())return true; // gün tamamen geçmiş
                if(r.tarih>today())return false;
                const esik=new Date();esik.setHours(18,30,0,0);
                return Date.now()>=esik.getTime();
              };
              const durumEksikVar=u.list.some(r=>r.tarih>=BILDIRIM_TAKIP_BASLANGIC&&!(r.log||[]).some(l=>l.islem?.includes("Durum:"))&&gunSonuGecti(r));
              const epilasyonEksikVar=u.list.some(r=>r.tarih>=EPILASYON_UYARI_BASLANGIC&&r.durum!=="Gelmedi"&&epilasyonDurum?.[r.hasta?.toLowerCase().trim()]!=="yesil"&&gecikti1_5Saat(r));
              const gecikmisEksik=durumEksikVar||epilasyonEksikVar;
              return(
                <div key={u.id} onClick={()=>{if(u.list.length===1)onRandevuTikla(u.list[0]);else setKumePopup({liste:u.list});}}
                  style={{display:"flex",alignItems:"center",gap:10,padding:"9px 10px",marginBottom:5,borderRadius:8,background:renk.bg,border:gecikmisEksik?"3px solid #dc2626":`1px solid ${renk.brd}`,boxShadow:gecikmisEksik?"0 0 0 2px rgba(220,38,38,0.25)":"none",cursor:"pointer"}}>
                  {gecikmisEksik&&<span title={[durumEksikVar&&"Durum (Seans/Kontrol/Gelmedi) hâlâ işaretlenmemiş",epilasyonEksikVar&&"Epilasyon kartı hâlâ doldurulmamış"].filter(Boolean).join(" · ")} style={{fontSize:13,flexShrink:0}}>⚠️</span>}
                  {!u.tel&&<span title="Telefon numarası kayıtlı değil" style={{fontSize:12,flexShrink:0}}>📵</span>}
                  <div style={{fontSize:11,fontWeight:700,color:"#fff",width:42,flexShrink:0}}>{u.saat}</div>
                  <div style={{flex:1,minWidth:0,fontSize:12.5,fontWeight:600,color:"#fff",display:"flex",alignItems:"center",gap:6}}>
                    {(()=>{
                      const ed=epilasyonDurum?.[u.hasta?.toLowerCase().trim()];
                      const bugunVeyaGelecekMi=u.list.some(r=>r.tarih>=today());
                      if(!bugunVeyaGelecekMi)return null;
                      if(ed==="yesil"||ed==="sari")return null;
                      // Yeni hasta mı kontrol et
                      const hastaKaydi=hastalar.find(h=>h.ad?.toLowerCase().trim()===u.hasta?.toLowerCase().trim());
                      if(hastaKaydi?.ilk_kez_epilasyon){
                        return <span title="İlk kez gelen hasta — arşivde dosyası yok" style={{fontSize:9,fontWeight:700,color:"#fff",background:"#2563eb",padding:"1px 5px",borderRadius:4,flexShrink:0}}>Yeni</span>;
                      }
                      return <span title="Arşivden dosyası çıkacak" style={{fontSize:12,flexShrink:0}}>📁</span>;
                    })()}
                    <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{u.hasta}</span>
                    {(()=>{
                      const ed=epilasyonDurum?.[u.hasta?.toLowerCase().trim()];
                      const bugunGirildi=epilasyonDurum?.[u.hasta?.toLowerCase().trim()+"_bugun"]==="girildi";
                      const gelecekMi=u.list.some(r=>r.tarih>today());
                      if(gelecekMi)return null;
                      const bugunMu=u.list.some(r=>r.tarih===today());
                      if(bugunMu){
                        // Randevu saati geçti mi?
                        const saatGecti=Date.now()>new Date(`${today()}T${u.saat}:00`).getTime();
                        if(!saatGecti){
                          // Saat henüz gelmedi — mevcut yeşil/sarı/gri rozet
                          const renkKart=ed==="yesil"?"#22c55e":ed==="sari"?"#eab308":"#9ca3af";
                          return <span title="Randevu saati gelmedi" style={{width:11,height:8,minWidth:11,borderRadius:2,background:renkKart,flexShrink:0,border:"1px solid rgba(0,0,0,0.15)"}}/>;
                        }
                        if(bugunGirildi){
                          // Saati geçti + dozlar girildi → YEŞİL
                          return <span title="Bugünkü seans dozları girilmiş ✅" style={{width:11,height:8,minWidth:11,borderRadius:2,background:"#22c55e",flexShrink:0,border:"1px solid rgba(0,0,0,0.15)"}}/>;
                        }
                        // Saati geçti + dozlar girilmedi → MAVİ
                        return <span title="Seans bitti ama dozlar henüz girilmedi" style={{width:11,height:8,minWidth:11,borderRadius:2,background:"#3b82f6",flexShrink:0,border:"1px solid rgba(0,0,0,0.15)"}}/>;
                      }
                      // Geçmiş günlerde: yeşil/sarı/gri kare rozet
                      const renkKart=ed==="yesil"?"#22c55e":ed==="sari"?"#eab308":"#9ca3af";
                      const baslikKart=ed==="yesil"?"Epilasyon kartı var (dijital seans girilmiş)":ed==="sari"?"Sadece kağıt kart fotoğrafı/notu var":"Epilasyon kartı yok";
                      return <span title={baslikKart} style={{width:11,height:8,minWidth:11,borderRadius:2,background:renkKart,flexShrink:0,border:"1px solid rgba(0,0,0,0.15)"}}/>;
                    })()}
                    {u.list.length>1&&<span style={{fontSize:9,background:"rgba(255,255,255,0.28)",borderRadius:8,padding:"1px 6px",fontWeight:700,flexShrink:0}}>{u.list.length} işlem</span>}
                  </div>
                  <span style={{display:"inline-flex",gap:2,flexShrink:0}}>
                    {Array.from({length:dilimSayisi(u.sure)}).map((_,di)=>(
                      <span key={di} style={{width:5,height:11,background:"rgba(255,255,255,0.9)",borderRadius:1}}/>
                    ))}
                  </span>
                  <div style={{fontSize:13,fontWeight:700,color:"#fff",flexShrink:0}}>{u.sure}dk{u.odeme?` · ${u.odeme}`:""}</div>
                  {u.durum&&<span style={{fontSize:10,fontWeight:700,color:"#fff",flexShrink:0}}>{u.durum==="Gelmedi"?"❌":u.durum==="Rütuş"?"⏳":"✔"}</span>}
                  {(()=>{
                    if(mobil)return null;
                    const digerOda=odaId==="alex"?"soprano":"alex";
                    const kisaAd=odaId==="alex"?"Sop":"Alex";
                    const dd=digerOdaDurumu(u.saat,digerOda);
                    const doluMu=dd.durum!=="bos";
                    if(!doluMu)return null;
                    return(
                      <span style={{background:"#dc2626",color:"#fff",fontSize:9,fontWeight:700,padding:"3px 8px",borderRadius:999,flexShrink:0,whiteSpace:"nowrap"}} title={`${kisaAd} — ${u.saat}: ${dd.metin}`}>
                        {kisaAd} D
                      </span>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }
  return(
    <div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12,flexWrap:"wrap",gap:8}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button onClick={prevDay} style={navBtnStyle}>←</button>
          <button onClick={nextDay} style={navBtnStyle}>→</button>
          <button onClick={()=>setSeciliTarih(today())} style={{...navBtnStyle,color:seciliTarih===today()?"#6366f1":"#444",fontWeight:seciliTarih===today()?600:400}}>Bugün</button>
          <div style={{fontWeight:600,fontSize:15}}>{formatDate(seciliTarih)}</div>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
          <input type="date" value={seciliTarih} onChange={e=>setSeciliTarih(e.target.value)} style={{border:"1px solid #ddd",borderRadius:8,padding:"6px 10px",fontSize:13,fontFamily:"inherit"}}/>
          <button onClick={()=>{setHastaAraPanel(p=>!p);setBosPanel(false);setBlokPanel(false);}} style={{...navBtnStyle,background:hastaAraPanel?"#eef0ff":"#f0f0ed",color:hastaAraPanel?"#4338ca":"#444",border:hastaAraPanel?"1px solid #a5b4fc":"1px solid #ddd"}}>👤 Hasta Ara</button>
          <button onClick={()=>{setBosPanel(p=>!p);setBlokPanel(false);setHastaAraPanel(false);}} style={{...navBtnStyle,background:bosPanel?"#eef0ff":"#f0f0ed",color:bosPanel?"#4338ca":"#444",border:bosPanel?"1px solid #a5b4fc":"1px solid #ddd"}}>🔍 Boş Randevu Bul</button>
          {(aktifRol==="yonetici"||aktifRol==="sekreter")&&<button onClick={()=>{setBlokPanel(p=>!p);setBosPanel(false);setHastaAraPanel(false);setDrYokPanel(false);}} style={{...navBtnStyle,background:blokPanel?"#fee2e2":"#f0f0ed",color:blokPanel?"#dc2626":"#444",border:blokPanel?"1px solid #fca5a5":"1px solid #ddd"}}>🔒 Blok Kapat</button>}
          {(aktifRol==="yonetici"||aktifRol==="sekreter")&&<button onClick={()=>{setDrYokPanel(p=>!p);setBosPanel(false);setHastaAraPanel(false);setBlokPanel(false);}} style={{...navBtnStyle,background:drYokPanel?"#fff7ed":"#f0f0ed",color:drYokPanel?"#c2410c":"#444",border:drYokPanel?"1px solid #fed7aa":"1px solid #ddd"}}>🩺 Dr. Yok</button>}
          {(aktifRol==="yonetici"||aktifRol==="sorumlu")&&<button onClick={()=>{if(!kasaSifre){const s=window.prompt("Şifre:");if(s==="SON26"||s==="5555"){setKasaSifre(true);setKasaPanel(p=>!p);setBosPanel(false);setHastaAraPanel(false);setBlokPanel(false);setDrYokPanel(false);}else{alert("Yanlış şifre!");}}else{setKasaPanel(p=>!p);setBosPanel(false);setHastaAraPanel(false);setBlokPanel(false);setDrYokPanel(false);}}} style={{...navBtnStyle,background:kasaPanel?"#fef3c7":"#f0f0ed",color:kasaPanel?"#92400e":"#444",border:kasaPanel?"1px solid #fcd34d":"1px solid #ddd"}}>🔎 Kontrol</button>}
        </div>
      </div>
      {hastaAraPanel&&<HastaAraPanel randevular={randevular} onDuzenle={(r)=>{setHastaAraPanel(false);onRandevuDuzenle(r);}} onKapat={()=>setHastaAraPanel(false)}/>}
      {drYokPanel&&<DrYokPanel bloklar={bloklar} blokEkle={blokEkle} blokSil={blokSil} seciliTarih={seciliTarih} showToast={showToast} onKapat={()=>setDrYokPanel(false)}/>}
      {kasaPanel&&<KasaKontrolPanel gunRandevular={[...alexR,...sopR]} seciliTarih={seciliTarih} onKapat={()=>setKasaPanel(false)}/>}
      {bosPanel&&<BosRandevuPanel randevular={randevular} bloklar={bloklar} setSeciliTarih={setSeciliTarih} onYeniRandevu={onYeniRandevu} onKapat={()=>setBosPanel(false)}/>}
      {blokPanel&&<BlokPanel bloklar={bloklar} blokEkle={blokEkle} blokSil={blokSil} seciliTarih={seciliTarih} showToast={showToast} onKapat={()=>setBlokPanel(false)}/>}
      <div style={{display:"flex",gap:8,marginBottom:10,flexWrap:"wrap"}}>
        {Object.entries(RENK).filter(([k])=>k!=="blok"&&k!=="gelmedi").map(([k,v])=>(
          <div key={k} style={{display:"flex",alignItems:"center",gap:4,fontSize:11,color:"#666"}}>
            <div style={{width:10,height:10,borderRadius:3,background:v.bg,flexShrink:0}}/>{v.label}
          </div>
        ))}
        <div style={{display:"flex",alignItems:"center",gap:4,fontSize:11,color:"#666"}}>
          <div style={{width:10,height:10,borderRadius:3,background:"repeating-linear-gradient(45deg,#888,#888 2px,#aaa 2px,#aaa 4px)",flexShrink:0}}/>Blok
        </div>
      </div>
      <div style={{display:"flex",gap:8,marginBottom:12}}>
        {[{l:"Alex",v:alexR.length,c:"#2d6a35"},{l:"Soprano",v:sopR.length,c:"#5b3fa0"},{l:"Gelmedi",v:[...alexR,...sopR].filter(r=>r.durum==="Gelmedi").length,c:"#b45309"},{l:"Toplam",v:alexR.length+sopR.length,c:"#555"}]
          .map(s=><div key={s.l} style={{flex:1,background:"#fff",border:"1px solid #e8e6e0",borderRadius:10,padding:"8px 12px"}}><div style={{fontSize:11,color:"#888"}}>{s.l}</div><div style={{fontSize:20,fontWeight:600,color:s.c}}>{s.v}</div></div>)}
      </div>
      {mobil?(
        <>
          <div style={{display:"flex",gap:8,marginBottom:10}}>
            {[["alex","🟢 Alex Lazer","#2d6a35"],["soprano","🟣 Soprano / Cilt / Forma","#5b3fa0"]].map(([key,label,color])=>(
              <button key={key} onClick={()=>setAktifOda(key)} style={{flex:1,padding:"10px 14px",borderRadius:10,border:aktifOda===key?`2px solid ${color}`:"1px solid #ddd",background:aktifOda===key?color+"14":"#f7f7f5",color:aktifOda===key?color:"#777",fontWeight:aktifOda===key?700:500,fontSize:13,cursor:"pointer"}}>{label}</button>
            ))}
          </div>
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
            {(()=>{
              const drYokVar=bloklar.some(b=>b.oda===aktifOda&&b.tarih===seciliTarih&&b.baslik==="DR_YOK");
              return drYokVar&&(
                <div style={{padding:"10px 14px",background:"#fff1f0",borderBottom:"1px solid #fecaca"}}>
                  <div style={{fontSize:16,fontWeight:800,color:"#dc2626",display:"flex",alignItems:"center",gap:6}}>
                    <span style={{fontSize:20}}>🚫</span>Dr. Yok
                    <span style={{fontWeight:600,fontSize:13,color:"#b91c1c"}}>({drYokAraligi(aktifOda)})</span>
                  </div>
                </div>
              );
            })()}
            <div style={{padding:"12px"}}>
              {aktifOda==="alex"
                ?renderOda(alexR,gunB.filter(b=>b.oda==="alex"),"alex")
                :renderOda(sopR,gunB.filter(b=>b.oda==="soprano"),"soprano")}
            </div>
          </div>
        </>
      ):(
        <div style={{display:"flex",gap:12}}>
          {[["🟢 Alex Lazer","#2d6a35","alex",alexR],["🟣 Soprano / Cilt / Forma","#5b3fa0","soprano",sopR]].map(([label,color,oda,liste])=>{
            const drYokVar=bloklar.some(b=>b.oda===oda&&b.tarih===seciliTarih&&b.baslik==="DR_YOK");
            return(
              <div key={oda} style={{flex:1,background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
                <div style={{padding:"10px 14px",borderBottom:"2px solid #e8e6e0",background:"#f7f7f5"}}>
                  <span style={{fontSize:13,fontWeight:600,color}}>{label}</span>
                  {drYokVar&&<div style={{fontSize:15,fontWeight:800,color:"#dc2626",marginTop:4,display:"flex",alignItems:"center",gap:6}}><span style={{fontSize:18}}>🚫</span>Dr. Yok <span style={{fontWeight:600,fontSize:12,color:"#b91c1c"}}>({drYokAraligi(oda)})</span></div>}
                </div>
                <div style={{padding:"12px"}}>{renderOda(liste,gunB.filter(b=>b.oda===oda),oda)}</div>
              </div>
            );
          })}
        </div>
      )}
      {kumePopup&&(
        <div onClick={()=>setKumePopup(null)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.25)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",paddingTop:"12vh"}}>
          <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:14,padding:16,width:300,maxHeight:"60vh",overflowY:"auto",boxShadow:"0 10px 40px rgba(0,0,0,0.3)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
              <span style={{fontWeight:700,fontSize:14}}>Bu saatteki randevular ({kumePopup.liste.length})</span>
              <span onClick={()=>setKumePopup(null)} style={{cursor:"pointer",color:"#999",fontSize:16,padding:"0 4px"}}>✕</span>
            </div>
            {kumePopup.liste.map(r=>(
              <div key={r.id} onClick={()=>{setKumePopup(null);onRandevuTikla(r);}} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"9px 10px",borderRadius:8,marginBottom:6,background:"#f5f4f1",cursor:"pointer"}}>
                <div>
                  <div style={{fontWeight:600,fontSize:13}}>{r.hasta}</div>
                  <div style={{fontSize:11,color:"#888"}}>{r.saat} · {r.sure}dk{r.odeme?` · ${r.odeme}`:""}</div>
                </div>
                <span style={{fontSize:11,fontWeight:600,color:r.durum==="Gelmedi"?"#dc2626":r.durum==="Rütuş"?"#b45309":"#16a34a"}}>{r.durum}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── HASTA ARA PANEL ──────────────────────────────────────────────────────────
function HastaAraPanel({randevular,onDuzenle,onKapat}){
  const [filtre,setFiltre]=useState("");
  const sonuclar=filtre.trim().length>=2
    ?randevular.filter(r=>r.hasta?.toLowerCase().includes(filtre.toLowerCase()))
      .sort((a,b)=>a.tarih>b.tarih?1:-1)
    :[];
  return(
    <div style={{background:"#fff",border:"1.5px solid #a5b4fc",borderRadius:12,padding:"1.25rem",marginBottom:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div style={{fontSize:15,fontWeight:600,color:"#4338ca"}}>🔍 Hasta Randevu Ara</div>
        <button onClick={onKapat} style={{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#aaa"}}>✕</button>
      </div>
      <input autoFocus value={filtre} onChange={e=>setFiltre(e.target.value)} placeholder="Hasta adı yazın..." style={{...inputStyle,marginBottom:12}}/>
      {filtre.trim().length>=2&&sonuclar.length===0&&<div style={{fontSize:13,color:"#aaa",textAlign:"center",padding:16}}>Bu isimde randevu bulunamadı.</div>}
      {sonuclar.length>0&&(
        <div>
          <div style={{fontSize:12,color:"#6366f1",fontWeight:600,marginBottom:8}}>{sonuclar.length} randevu bulundu</div>
          {sonuclar.map(r=>(
            <div key={r.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 14px",background:"#f7f7f5",borderRadius:10,marginBottom:6,gap:10}}>
              <div>
                <div style={{fontWeight:600,fontSize:14}}>{r.hasta}</div>
                <div style={{fontSize:12,color:"#666",marginTop:2}}>
                  📅 {r.tarih} · ⏰ {r.saat} · {r.sure}dk
                  <span style={{marginLeft:8,color:r.oda==="alex"?"#2d6a35":"#5b3fa0",fontWeight:500}}>{r.oda==="alex"?"Alex":"Soprano"}</span>
                </div>
                {r.bolgeler?.length>0&&<div style={{fontSize:11,color:"#aaa",marginTop:2}}>{r.bolgeler.join(" · ")}</div>}
                <div style={{fontSize:11,marginTop:2}}>
                  <span style={{color:r.durum==="Gelmedi"?"#dc2626":r.durum==="Rütuş"?"#b45309":"#16a34a",fontWeight:500}}>{r.durum}</span>
                  {r.odeme&&<span style={{color:"#888",marginLeft:8}}>{r.odeme}</span>}
                </div>
              </div>
              <button onClick={()=>onDuzenle(r)} style={{...btnPrimary,fontSize:12,padding:"6px 14px",whiteSpace:"nowrap"}}>Düzenle</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


// ── DOKTOR YOK PANEL ─────────────────────────────────────────────────────────
function DrYokPanel({bloklar,blokEkle,blokSil,seciliTarih,showToast,onKapat}){
  const [basTarih,setBasTarih]=useState(seciliTarih);
  const [bitTarih,setBitTarih]=useState(seciliTarih);
  const [tumGun,setTumGun]=useState(true);
  const [basSaat,setBasSaat]=useState("09:00");
  const [bitSaat,setBitSaat]=useState("20:00");
  const drYokBloklar=bloklar.filter(b=>b.baslik==="DR_YOK");

  async function ekle(){
    const yeniBloklar=[];
    const s=9*60,e=20*60;
    const sure=tumGun?(e-s):timeToMin(bitSaat)-timeToMin(basSaat);
    const saat=tumGun?"09:00":basSaat;
    let tarih=basTarih;
    while(tarih<=bitTarih){
      yeniBloklar.push({oda:"alex",tarih,saat,sure,baslik:"DR_YOK"});
      yeniBloklar.push({oda:"soprano",tarih,saat,sure,baslik:"DR_YOK"});
      tarih=addDays(tarih,1);
    }
    await blokEkle(yeniBloklar);
    showToast("Doktor yok günleri işaretlendi.");
  }

  return(
    <div style={{background:"#fff",border:"1.5px solid #fed7aa",borderRadius:12,padding:"1.25rem",marginBottom:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div style={{fontSize:15,fontWeight:600,color:"#c2410c"}}>🩺 Doktor Yok Günleri</div>
        <button onClick={onKapat} style={{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#aaa"}}>✕</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        <div><Label>Başlangıç Tarihi</Label><input type="date" value={basTarih} onChange={e=>setBasTarih(e.target.value)} style={inputStyle}/></div>
        <div><Label>Bitiş Tarihi</Label><input type="date" value={bitTarih} onChange={e=>setBitTarih(e.target.value)} style={inputStyle}/></div>
      </div>
      <div style={{display:"flex",gap:8,marginBottom:12}}>
        <button onClick={()=>setTumGun(true)} style={chipStyle(tumGun)}>Tüm Gün</button>
        <button onClick={()=>setTumGun(false)} style={chipStyle(!tumGun)}>Belirli Saatler</button>
      </div>
      {!tumGun&&<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        <div><Label>Başlangıç Saati</Label><select value={basSaat} onChange={e=>setBasSaat(e.target.value)} style={inputStyle}>{SAATLER.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
        <div><Label>Bitiş Saati</Label><select value={bitSaat} onChange={e=>setBitSaat(e.target.value)} style={inputStyle}>{SAATLER.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
      </div>}
      <button onClick={ekle} style={{...btnPrimary,background:"#c2410c",marginBottom:14}}>İşaretle</button>
      {drYokBloklar.filter(b=>b.tarih>=today()).length>0&&(
        <div>
          <div style={{fontSize:12,fontWeight:600,color:"#999",marginBottom:6,textTransform:"uppercase",letterSpacing:1}}>İşaretli Günler</div>
          {[...new Set(drYokBloklar.filter(b=>b.oda==="alex"&&b.tarih>=today()).map(b=>b.tarih))].sort().map(tarih=>(
            <div key={tarih} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#fff7ed",borderRadius:8,marginBottom:4,fontSize:13}}>
              <span>🩺 {tarih}</span>
              <button onClick={()=>{drYokBloklar.filter(b=>b.tarih===tarih).forEach(b=>blokSil(b.id));}} style={{background:"none",border:"none",color:"#dc2626",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


// ── KASA KONTROL PANEL ───────────────────────────────────────────────────────
function KasaKontrolPanel({gunRandevular,seciliTarih,onKapat}){
  const [sonuclar,setSonuclar]=useState(null);
  const [yukleniyor,setYukleniyor]=useState(false);
  const seanslar=gunRandevular.filter(r=>r.durum==="Seans");
  const KASA_URL="https://pwcyawsgjzjcydcisyvy.supabase.co";
  const KASA_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB3Y3lhd3NnanpqY3lkY2lzeXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNDA4MDEsImV4cCI6MjA5NDcxNjgwMX0.gnee9oYsFpxzdb_-H-JtRC2fU0Imj2Dajybt7or9a0Y";

  async function kontrol(){
    setYukleniyor(true);
    const ertesiGun=addDays(seciliTarih,1);
    const gunler=ertesiGun<=today()?[seciliTarih,ertesiGun]:[seciliTarih];
    try{
      const istekler=gunler.map(g=>fetch(`${KASA_URL}/rest/v1/hastalar?tarih=eq.${g}&select=id,ad`,{
        headers:{"Content-Type":"application/json","apikey":KASA_KEY,"Authorization":"Bearer "+KASA_KEY}
      }).then(r=>r.json()));
      const sonuclarListesi=await Promise.all(istekler);
      const tumKasaKayitlari=sonuclarListesi.flat().filter(Boolean);
      const sonuc=seanslar.map(r=>({hasta:r.hasta,oda:r.oda,saat:r.saat,kasada:tumKasaKayitlari.some(h=>benzerlik(h.ad||"",r.hasta||"")>=0.7)}));
      setSonuclar(sonuc);
    } catch(e){
      setSonuclar(seanslar.map(r=>({hasta:r.hasta,oda:r.oda,saat:r.saat,kasada:false})));
    }
    setYukleniyor(false);
  }

  const kasadaVar=sonuclar?.filter(s=>s.kasada)||[];
  const kasadaYok=sonuclar?.filter(s=>!s.kasada)||[];

  return(
    <div style={{background:"#fff",border:"1.5px solid #fcd34d",borderRadius:12,padding:"1.25rem",marginBottom:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div style={{fontSize:15,fontWeight:600,color:"#92400e"}}>🔎 Kontrol — {seciliTarih}{addDays(seciliTarih,1)<=today()?` (+ ${addDays(seciliTarih,1)} kasası da aranıyor)`:""}</div>
        <button onClick={onKapat} style={{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#aaa"}}>✕</button>
      </div>
      {seanslar.length===0?(
        <div style={{fontSize:13,color:"#aaa",textAlign:"center",padding:16}}>Bu günde seans kaydı yok.</div>
      ):(
        <>
          <div style={{fontSize:13,color:"#666",marginBottom:12}}>
            Takvimde <strong>{seanslar.length}</strong> seans var.
          </div>
          <button onClick={kontrol} disabled={yukleniyor} style={{...btnPrimary,background:"#92400e",marginBottom:14}}>
            {yukleniyor?"Kontrol ediliyor...":"Kasayı Kontrol Et"}
          </button>
          {sonuclar&&(
            <div>
              {/* İstatistik özeti */}
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:14}}>
                <div style={{background:"#f7f7f5",borderRadius:8,padding:"8px 12px",textAlign:"center"}}>
                  <div style={{fontSize:11,color:"#888"}}>Takvimde</div>
                  <div style={{fontSize:20,fontWeight:700}}>{seanslar.length}</div>
                </div>
                <div style={{background:"#f0fdf4",borderRadius:8,padding:"8px 12px",textAlign:"center"}}>
                  <div style={{fontSize:11,color:"#16a34a"}}>Kasada ✅</div>
                  <div style={{fontSize:20,fontWeight:700,color:"#16a34a"}}>{kasadaVar.length}</div>
                </div>
                <div style={{background:"#fff0f0",borderRadius:8,padding:"8px 12px",textAlign:"center"}}>
                  <div style={{fontSize:11,color:"#dc2626"}}>Kasada Yok ⚠️</div>
                  <div style={{fontSize:20,fontWeight:700,color:"#dc2626"}}>{kasadaYok.length}</div>
                </div>
              </div>
              {/* 2 sütun görünüm */}
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
                {/* Kasada olmayanlar - sol */}
                <div>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                    <div style={{fontSize:12,fontWeight:600,color:"#dc2626"}}>⚠️ Kasada Yok ({kasadaYok.length})</div>
                    {kasadaYok.length>0&&<button onClick={()=>{
                      const liste=kasadaYok.map(s=>s.hasta+" ("+(s.oda==="alex"?"Alex":"Soprano")+") "+s.saat).join("\n");
                      navigator.clipboard.writeText(liste).then(()=>alert("Panoya kopyalandı!"));
                    }} style={{...btnSecondary,fontSize:10,padding:"3px 8px"}}>📋 Kopyala</button>}
                  </div>
                  {kasadaYok.length===0?<div style={{fontSize:12,color:"#aaa",textAlign:"center",padding:8}}>Hepsi kasada ✅</div>:
                  kasadaYok.map((s,i)=>(
                    <div key={i} style={{padding:"8px 10px",background:"#fff0f0",border:"1px solid #fca5a5",borderRadius:8,marginBottom:4}}>
                      <div style={{fontWeight:600,fontSize:13}}>{s.hasta}</div>
                      <div style={{fontSize:11,color:"#888"}}>{s.oda==="alex"?"🟢":"🟣"} {s.saat}</div>
                    </div>
                  ))}
                </div>
                {/* Kasada olanlar - sağ */}
                <div>
                  <div style={{fontSize:12,fontWeight:600,color:"#16a34a",marginBottom:8}}>✅ Kasada Var ({kasadaVar.length})</div>
                  {kasadaVar.length===0?<div style={{fontSize:12,color:"#aaa",textAlign:"center",padding:8}}>Kasada kayıt yok</div>:
                  kasadaVar.map((s,i)=>(
                    <div key={i} style={{padding:"8px 10px",background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8,marginBottom:4}}>
                      <div style={{fontWeight:600,fontSize:13}}>{s.hasta}</div>
                      <div style={{fontSize:11,color:"#888"}}>{s.oda==="alex"?"🟢":"🟣"} {s.saat}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const navBtnStyle={background:"#f0f0ed",border:"1px solid #ddd",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:14,fontFamily:"inherit"};

// ── BOŞ RANDEVU BUL ──────────────────────────────────────────────────────────
function BosRandevuPanel({randevular,bloklar,setSeciliTarih,onYeniRandevu,onKapat}){
  const [oda,setOda]=useState("alex");const [bolgeler,setBolgeler]=useState([]);const [sure,setSure]=useState(30);
  const [gunFiltre,setGunFiltre]=useState("hepsi");const [saatFiltre,setSaatFiltre]=useState("hepsi");
  const [aralikGun,setAralikGun]=useState(14);const [sonuclar,setSonuclar]=useState(null);
  const bolgeListesi=oda==="alex"?ALEX_BOLGELER:SOPRANO_BOLGELER;
  function toggleBolge(b){const yeni=bolgeler.includes(b)?bolgeler.filter(x=>x!==b):[...bolgeler,b];setBolgeler(yeni);const t=yeni.reduce((s,x)=>s+(BOLGE_SURELER[x]||15),0);if(t>0)setSure(t);}
  function bul(){
    const sonuc=[];
    const baslangic=aralikGun===30?25:0;
    const bitis=aralikGun===30?35:aralikGun;
    for(let i=baslangic;i<bitis;i++){
      const tarih=addDays(today(),i);const dow=dayOfWeek(tarih);
      if(dow===0)continue; // Pazar günleri her zaman atla
      if(gunFiltre==="haftaici"&&dow===6)continue;
      if(gunFiltre==="haftasonu"&&dow!==6)continue;
      const S=odaBaslangicSaat(tarih),E=odaKapanisSaat(oda,tarih);
      for(let t=S;t+sure<=E;t+=15){
        const saat=minToTime(t);const bitis=t+sure;
        if(saatFiltre==="sabah"&&t>=13*60)continue;
        if(saatFiltre==="ogle_sonrasi"&&(t<13*60||t>=17*60))continue;
        if(saatFiltre==="17_sonrasi"&&t<17*60)continue;
        const rc=randevular.filter(r=>r.oda===oda&&r.tarih===tarih).some(r=>{const b=timeToMin(r.saat),e=b+r.sure;return t<e&&bitis>b;});
        const bc=bloklar.filter(b=>b.oda===oda&&b.tarih===tarih).some(b=>{const bb=timeToMin(b.saat),be=bb+b.sure;return t<be&&bitis>bb;});
        if(!rc&&!bc){if(!sonuc.some(s=>s.tarih===tarih&&s.saat===saat))sonuc.push({tarih,saat});if(sonuc.filter(s=>s.tarih===tarih).length>=3)break;}
      }
      if(sonuc.length>=15)break;
    }
    setSonuclar(sonuc);
  }
  function secVeGit(s){setSeciliTarih(s.tarih);onYeniRandevu(oda,s.saat);onKapat();}
  const gruplar={};(sonuclar||[]).forEach(s=>{if(!gruplar[s.tarih])gruplar[s.tarih]=[];gruplar[s.tarih].push(s.saat);});
  return(
    <div style={{background:"#fff",border:"1.5px solid #a5b4fc",borderRadius:12,padding:"1.25rem",marginBottom:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div style={{fontSize:15,fontWeight:600,color:"#4338ca"}}>🔍 Boş Randevu Bul</div>
        <button onClick={onKapat} style={{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#aaa"}}>✕</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        <div><Label>Oda</Label><div style={{display:"flex",gap:6}}>{[["alex","Alex"],["soprano","Soprano"]].map(([k,l])=><button key={k} onClick={()=>{setOda(k);setBolgeler([]);}} style={chipStyle(oda===k)}>{l}</button>)}</div></div>
        <div><Label>Süre (dk)</Label><input type="number" min={5} max={240} step={5} value={sure} onChange={e=>setSure(Number(e.target.value))} style={inputStyle}/></div>
      </div>
      <Label>İşlemler</Label>
      <div style={{display:"flex",flexWrap:"wrap",gap:5,marginBottom:12}}>{bolgeListesi.map(b=><button key={b} onClick={()=>toggleBolge(b)} style={chipStyle(bolgeler.includes(b))}>{b}</button>)}</div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:12}}>
        <div><Label>Gün</Label><select value={gunFiltre} onChange={e=>setGunFiltre(e.target.value)} style={inputStyle}><option value="hepsi">Tüm günler</option><option value="haftaici">Hafta içi</option><option value="haftasonu">Hafta sonu</option></select></div>
        <div><Label>Saat</Label><select value={saatFiltre} onChange={e=>setSaatFiltre(e.target.value)} style={inputStyle}><option value="hepsi">Tüm saatler</option><option value="sabah">Sabah (09-13)</option><option value="ogle_sonrasi">Öğleden sonra</option><option value="17_sonrasi">17:00 sonrası</option></select></div>
        <div><Label>Kaç gün?</Label><select value={aralikGun} onChange={e=>setAralikGun(Number(e.target.value))} style={inputStyle}><option value={7}>1 hafta</option><option value={14}>2 hafta</option><option value={30}>1 Ay Sonra Randevu</option></select></div>
      </div>
      <button onClick={bul} style={{...btnPrimary,marginBottom:14}}>Boş Randevu Getir</button>
      {sonuclar!==null&&(Object.keys(gruplar).length===0?<div style={{fontSize:13,color:"#888"}}>Bu kriterlerde boş randevu bulunamadı.</div>:(
        <div>
          <div style={{fontSize:12,color:"#6366f1",fontWeight:600,marginBottom:8}}>✅ {sonuclar.length} slot bulundu:</div>
          {Object.entries(gruplar).map(([tarih,saatler])=>(
            <div key={tarih} style={{marginBottom:10}}>
              <div style={{fontSize:12,fontWeight:600,color:"#555",marginBottom:5}}>{formatDateShort(tarih)}</div>
              <div style={{display:"flex",flexWrap:"wrap",gap:6}}>{saatler.map(s=><button key={s} onClick={()=>secVeGit({tarih,saat:s})} style={{padding:"5px 14px",background:"#eef0ff",color:"#4338ca",border:"1.5px solid #a5b4fc",borderRadius:20,fontSize:13,cursor:"pointer",fontWeight:500,fontFamily:"inherit"}}>{s}</button>)}</div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ── BLOK PANEL ───────────────────────────────────────────────────────────────
function BlokPanel({bloklar,blokEkle,blokSil,seciliTarih,showToast,onKapat}){
  const [oda,setOda]=useState("alex");const [baslik,setBaslik]=useState("Öğle Arası");
  const [saat,setSaat]=useState("13:00");const [sure,setSure]=useState(60);const [tekrar,setTekrar]=useState("tek");
  const gunBloklar=bloklar.filter(b=>b.tarih===seciliTarih);
  function ekle(){
    if(!baslik.trim()){showToast("Başlık girin","error");return;}
    const yeniBloklar=[];
    if(tekrar==="tek"){
      const odalar=oda==="ikisi"?["alex","soprano"]:[oda];
      odalar.forEach(o=>yeniBloklar.push({oda:o,tarih:seciliTarih,saat,sure,baslik:baslik.trim()}));
    } else {
      const gun=tekrar==="3ay"||tekrar==="3ayhergün"?90:60;
      for(let i=0;i<gun;i++){
        const t=addDays(seciliTarih,i);const dow=dayOfWeek(t);
        if((tekrar==="haftaici"||tekrar==="3ay")&&(dow===0||dow===6))continue;
        const odalar=oda==="ikisi"?["alex","soprano"]:[oda];
        odalar.forEach(o=>yeniBloklar.push({oda:o,tarih:t,saat,sure,baslik:baslik.trim()}));
      }
    }
    blokEkle(yeniBloklar);
  }
  return(
    <div style={{background:"#fff",border:"1.5px solid #fca5a5",borderRadius:12,padding:"1.25rem",marginBottom:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div style={{fontSize:15,fontWeight:600,color:"#dc2626"}}>🔒 Blok Kapat</div>
        <button onClick={onKapat} style={{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#aaa"}}>✕</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
        <div><Label>Oda</Label><div style={{display:"flex",gap:6}}>{[["alex","Alex"],["soprano","Soprano"],["ikisi","Her ikisi"]].map(([k,l])=><button key={k} onClick={()=>setOda(k)} style={chipStyle(oda===k)}>{l}</button>)}</div></div>
        <div><Label>Başlık</Label><input value={baslik} onChange={e=>setBaslik(e.target.value)} style={inputStyle}/></div>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:12}}>
        <div><Label>Başlangıç</Label><select value={saat} onChange={e=>setSaat(e.target.value)} style={inputStyle}>{SAATLER.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
        <div><Label>Süre (dk)</Label><input type="number" min={15} max={480} step={15} value={sure} onChange={e=>setSure(Number(e.target.value))} style={inputStyle}/></div>
        <div><Label>Tekrar</Label><select value={tekrar} onChange={e=>setTekrar(e.target.value)} style={inputStyle}><option value="tek">Sadece bugün</option><option value="haftaici">60 gün hafta içi</option><option value="3ay">3 ay hafta içi</option><option value="hergün">60 gün her gün</option><option value="3ayhergün">3 ay her gün</option></select></div>
      </div>
      <button onClick={ekle} style={{...btnPrimary,background:"#dc2626",marginBottom:14}}>Bloğu Ekle</button>
      {/* Mevcut bloklar - Alex */}
      {bloklar.filter(b=>b.oda==="alex"&&b.tarih>=today()).length>0&&(
        <div style={{marginTop:14}}>
          <div style={{fontSize:12,fontWeight:600,color:"#2d6a35",marginBottom:6,textTransform:"uppercase",letterSpacing:1}}>🟢 Alex — Gelecek Bloklar</div>
          {bloklar.filter(b=>b.oda==="alex"&&b.tarih>=today()).sort((a,b)=>a.tarih.localeCompare(b.tarih)).slice(0,10).map(b=>(
            <div key={b.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#f0fdf4",borderRadius:8,marginBottom:4,fontSize:13,border:"1px solid #bbf7d0"}}>
              <span>{b.tarih} · {b.baslik} · {b.saat} · {b.sure}dk</span>
              <button onClick={()=>{if(window.confirm(`"${b.baslik}" bloğunu sil?`))blokSil(b.id);}} style={{background:"none",border:"none",color:"#dc2626",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
          ))}
          {bloklar.filter(b=>b.oda==="alex"&&b.tarih>=today()).length>10&&(
            <div style={{fontSize:12,color:"#888",textAlign:"center"}}>...ve {bloklar.filter(b=>b.oda==="alex"&&b.tarih>=today()).length-10} blok daha</div>
          )}
          <button onClick={()=>{if(window.confirm("Alex'teki TÜM gelecek blokları silmek istiyorsunuz?"))bloklar.filter(b=>b.oda==="alex"&&b.tarih>=today()).forEach(b=>blokSil(b.id));}} style={{...btnSecondary,fontSize:11,padding:"4px 10px",color:"#dc2626",borderColor:"#fca5a5",marginTop:6}}>Alex bloklarını temizle</button>
        </div>
      )}
      {/* Mevcut bloklar - Soprano */}
      {bloklar.filter(b=>b.oda==="soprano"&&b.tarih>=today()).length>0&&(
        <div style={{marginTop:14}}>
          <div style={{fontSize:12,fontWeight:600,color:"#5b3fa0",marginBottom:6,textTransform:"uppercase",letterSpacing:1}}>🟣 Soprano — Gelecek Bloklar</div>
          {bloklar.filter(b=>b.oda==="soprano"&&b.tarih>=today()).sort((a,b)=>a.tarih.localeCompare(b.tarih)).slice(0,10).map(b=>(
            <div key={b.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#f5f3ff",borderRadius:8,marginBottom:4,fontSize:13,border:"1px solid #c4b5fd"}}>
              <span>{b.tarih} · {b.baslik} · {b.saat} · {b.sure}dk</span>
              <button onClick={()=>{if(window.confirm(`"${b.baslik}" bloğunu sil?`))blokSil(b.id);}} style={{background:"none",border:"none",color:"#dc2626",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
          ))}
          {bloklar.filter(b=>b.oda==="soprano"&&b.tarih>=today()).length>10&&(
            <div style={{fontSize:12,color:"#888",textAlign:"center"}}>...ve {bloklar.filter(b=>b.oda==="soprano"&&b.tarih>=today()).length-10} blok daha</div>
          )}
          <button onClick={()=>{if(window.confirm("Soprano'daki TÜM gelecek blokları silmek istiyorsunuz?"))bloklar.filter(b=>b.oda==="soprano"&&b.tarih>=today()).forEach(b=>blokSil(b.id));}} style={{...btnSecondary,fontSize:11,padding:"4px 10px",color:"#dc2626",borderColor:"#fca5a5",marginTop:6}}>Soprano bloklarını temizle</button>
        </div>
      )}
      {/* Bu günün blokları */}
      {gunBloklar.filter(b=>b.baslik!=="DR_YOK").length>0&&(
        <div style={{marginTop:14}}>
          <div style={{fontSize:12,fontWeight:600,color:"#999",marginBottom:6,textTransform:"uppercase",letterSpacing:1}}>Bu günün blokları</div>
          {gunBloklar.filter(b=>b.baslik!=="DR_YOK").map(b=>(
            <div key={b.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#f7f7f5",borderRadius:8,marginBottom:4,fontSize:13}}>
              <span>🔒 {b.baslik} · {b.oda==="alex"?"Alex":"Soprano"} · {b.saat} · {b.sure}dk</span>
              <button onClick={()=>blokSil(b.id)} style={{background:"none",border:"none",color:"#dc2626",cursor:"pointer",fontSize:16}}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── SÜRE KONTROL ─────────────────────────────────────────────────────────────
function SureKontrol({sure,setSure}){
  const [duz,setDuz]=useState(false);const [gec,setGec]=useState(String(sure));
  useEffect(()=>{setGec(String(sure));},[sure]);
  function onBlur(){const v=parseInt(gec);if(!isNaN(v)&&v>=5&&v<=300)setSure(v);else setGec(String(sure));setDuz(false);}
  return(
    <div style={{display:"flex",alignItems:"center",gap:6}}>
      <button onClick={()=>setSure(s=>Math.max(5,s-5))} style={sureBtnStyle}>−</button>
      {duz?<input autoFocus value={gec} onChange={e=>setGec(e.target.value)} onBlur={onBlur} onKeyDown={e=>{if(e.key==="Enter")onBlur();if(e.key==="Escape"){setGec(String(sure));setDuz(false);}}} style={{width:60,textAlign:"center",padding:"5px 6px",border:"1.5px solid #6366f1",borderRadius:7,fontSize:14,fontFamily:"inherit",outline:"none"}}/>
      :<div onClick={()=>setDuz(true)} style={{minWidth:60,textAlign:"center",padding:"5px 6px",border:"1.5px solid #6366f1",borderRadius:7,fontSize:14,fontWeight:600,color:"#4338ca",background:"#eef0ff",cursor:"text",userSelect:"none"}}>{sure} dk</div>}
      <button onClick={()=>setSure(s=>Math.min(300,s+5))} style={sureBtnStyle}>+</button>
    </div>
  );
}
const sureBtnStyle={width:32,height:32,border:"1px solid #ddd",borderRadius:8,background:"#f5f5f2",cursor:"pointer",fontSize:18,fontFamily:"inherit",display:"flex",alignItems:"center",justifyContent:"center",color:"#444"};

// ── RANDEVU FORM ─────────────────────────────────────────────────────────────
function RandevuForm({basData,hastalar,hastaEkleDB,aktifRol,onKaydet,onIptal,duzenleme}){
  const [oda,setOda]=useState(basData.oda||"alex");
  const [hasta,setHasta]=useState(basData.hasta||"");const [hastaId,setHastaId]=useState(basData.hastaId||null);const [hastaTel,setHastaTel]=useState(basData.tel||"");const [hastaCinsiyet,setHastaCinsiyet]=useState(basData.cinsiyet||"Bayan");
  const [tarih,setTarih]=useState(basData.tarih||today());const [saat,setSaat]=useState(basData.saat||"09:00");
  const [seciliBolgeler,setSeciliBolgeler]=useState(basData.bolgeler||[]);
  const [sure,setSure]=useState(basData.sure||15);const [manuelSure,setManuelSure]=useState(!!basData.sure);
  const [durum,setDurum]=useState(basData.durum||"Seans");const [odeme,setOdeme]=useState(basData.odeme||null);
  const [notlar,setNotlar]=useState(basData.notlar||"");
  const [yeniHasta,setYeniHasta]=useState(false);const [yeniAd,setYeniAd]=useState("");const [yeniTel,setYeniTel]=useState("");
  const [ilkKezEpilasyon,setIlkKezEpilasyon]=useState(false);
  const [hastaFiltre,setHastaFiltre]=useState("");const [kayitYapiliyor,setKayitYapiliyor]=useState(false);
  const [kasaKontrol,setKasaKontrol]=useState(null);
  const kasaTimerRef=useRef(null);
  const bolgeler=oda==="alex"?ALEX_BOLGELER:SOPRANO_BOLGELER;
  const durumlar=oda==="alex"?DURUMLAR_ALEX:DURUMLAR_SOPRANO;
  useEffect(()=>{if(manuelSure)return;const t=seciliBolgeler.reduce((s,b)=>s+(BOLGE_SURELER[b]||15),0);setSure(durum==="Rütuş"?Math.ceil((t||15)/2):(t||15));},[seciliBolgeler,durum,manuelSure]);
  function handleSureChange(v){setSure(v);setManuelSure(true);}
  function toggleBolge(b){setManuelSure(false);setSeciliBolgeler(prev=>prev.includes(b)?prev.filter(x=>x!==b):[...prev,b]);}
  async function hastaEkle(){
    if(!yeniAd.trim())return;
    const yeni=await hastaEkleDB(yeniAd.trim(),yeniTel.trim(),hastaCinsiyet);
    if(yeni){setHasta(yeni.ad);setHastaId(yeni.id);setHastaTel(yeni.tel||"");setHastaCinsiyet(yeni.cinsiyet||"Bayan");setYeniHasta(false);setYeniAd("");setYeniTel("");}
  }
  async function submit(){
    let aktifHasta=hasta;
    let aktifHastaId=hastaId;
    if(!aktifHasta&&hastaFiltre.trim()){
      aktifHasta=hastaFiltre.trim();
    }
    if(!aktifHasta){alert("Hasta adı girin.");return;}
    if(!hastaTel.trim()&&!hastaId){alert("Telefon numarası zorunludur.");return;}
    if(hastaTel.trim()&&!telefonGecerliMi(hastaTel)){alert("Başında 0 olmadan 10 hane yazın. Örnek: 5321234567");return;}
    if(!hastaCinsiyet){alert("Cinsiyet seçimi zorunludur.");return;}
    if(seciliBolgeler.length===0){alert("En az bir bölge seçin.");return;}
    setKayitYapiliyor(true);
    // Hasta kartına bağlama — HER DURUMDA hasta kaydı olmalı, yoksa oluştur/bul
    let ilkKez=false;
    if(!aktifHastaId&&aktifHasta.trim()){
      if(oda==="alex"||oda==="soprano"){
        ilkKez=window.confirm("Bu hasta ilk defa mı epilasyona geliyor?\n\n✅ Evet → Tamam\n❌ Hayır → İptal");
        setIlkKezEpilasyon(ilkKez);
      }
      const yeni=await hastaEkleDB(aktifHasta.trim(),hastaTel||"",hastaCinsiyet,ilkKez);
      if(yeni) aktifHastaId=yeni.id;
    }
    // Hasta kartına bağlanamadıysa kaydetmeyi engelle — bu olmadan epilasyon kartı, istatistikler çalışmaz
    if(!aktifHastaId){
      alert("⚠️ Hasta kaydı oluşturulamadı. Lütfen hastayı listeden seçin veya tekrar deneyin.");
      setKayitYapiliyor(false);
      return;
    }
    await onKaydet({id:basData.id||null,oda,hasta:aktifHasta,hastaId:aktifHastaId,tarih,saat,sure,bolgeler:seciliBolgeler,durum,odeme,notlar,tel:telefonNormalize(hastaTel),cinsiyet:hastaCinsiyet});
    setKayitYapiliyor(false);
  }
  const _tfr=telefonNormalize(hastaFiltre);
  const filtreliHastalar=hastaFiltre.trim().length>=1?hastalar.filter(h=>(h.ad||"").toLocaleLowerCase("tr").includes(hastaFiltre.toLocaleLowerCase("tr"))||h.hasta_id?.includes(hastaFiltre)||(_tfr.length>=2&&telefonNormalize(h.tel).includes(_tfr))||(hastaFiltre.trim().length>=3&&benzerlik(h.ad,hastaFiltre)>=0.6)):[];
  const otomatikSure=(()=>{const t=seciliBolgeler.reduce((s,b)=>s+(BOLGE_SURELER[b]||15),0);return durum==="Rütuş"?Math.ceil((t||15)/2):(t||15);})();
  const onizlemeRenk=islemRenk(seciliBolgeler,oda,durum);
  return(
    <div>
      <h2 style={modalTitleStyle}>{duzenleme?"Randevu Düzenle":"Yeni Randevu"}</h2>
      <Label>Oda</Label>
      <div style={{display:"flex",gap:8,marginBottom:14}}>{[["alex","🟢 Alex Lazer"],["soprano","🟣 Soprano / Cilt / Forma"]].map(([k,l])=><button key={k} onClick={()=>{setOda(k);setSeciliBolgeler([]);setManuelSure(false);}} style={chipStyle(oda===k)}>{l}</button>)}</div>
      <Label>Hasta</Label>
      {!yeniHasta&&(
        <div style={{marginBottom:14}}>
          <input value={hastaFiltre} onChange={e=>{
            const val=e.target.value;
            setHastaFiltre(val);
            setKasaKontrol(null);
            if(kasaTimerRef.current) clearTimeout(kasaTimerRef.current);
            if(val.trim().length>=2){
              kasaTimerRef.current=setTimeout(async()=>{
                const sonuc=await kasadaHastaVarMi(val.trim());
                setKasaKontrol(sonuc);
              },500);
            }
          }} placeholder="İsim, ID veya telefon ara..." style={inputStyle}/>
          {kasaKontrol!==null&&kasaKontrol.length===0&&hastaFiltre.trim().length>=2&&<div style={{fontSize:12,color:"#dc2626",background:"#fee2e2",border:"1px solid #fca5a5",borderRadius:8,padding:"6px 10px",marginTop:4}}>⚠️ Bu hasta kasada kayıtlı değil!</div>}
          {kasaKontrol!==null&&kasaKontrol.length>0&&<div style={{fontSize:12,color:"#16a34a",background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8,padding:"6px 10px",marginTop:4}}>✅ Kasada kayıtlı.</div>}
          <div style={{maxHeight:130,overflowY:"auto",border:"1px solid #e0e0da",borderRadius:8,marginTop:4}}>
            {filtreliHastalar.map(h=><div key={h.id} onClick={()=>{setHasta(h.ad);setHastaId(h.id);setHastaTel(h.tel||"");setHastaCinsiyet(h.cinsiyet||"Bayan");setHastaFiltre("");}} style={{padding:"7px 12px",cursor:"pointer",background:hastaId===h.id?"#eef0ff":"transparent",borderBottom:"1px solid #f0f0ec",fontSize:14}}><strong>{h.ad}</strong>{h.hasta_id&&<span style={{background:"#6366f1",color:"#fff",fontSize:11,fontWeight:700,padding:"1px 7px",borderRadius:20,marginLeft:8}}>#{h.hasta_id}</span>}{h.tel&&<span style={{color:"#999",marginLeft:8,fontSize:12}}>{h.tel}</span>}</div>)}
          </div>
          {!hasta&&hastaFiltre.trim().length>=2&&filtreliHastalar.length>0&&(
            <div style={{marginTop:6,display:"flex",flexDirection:"column",gap:6}}>
              <button onClick={()=>{setHasta(hastaFiltre.toLocaleUpperCase("tr"));setHastaFiltre("");}} style={{fontSize:12,padding:"8px 12px",background:"#fffbeb",border:"1px solid #fcd34d",borderRadius:8,cursor:"pointer",color:"#92400e",fontWeight:600,textAlign:"left"}}>➕ "{hastaFiltre}" yeni hasta olarak ekle</button>
            </div>
          )}
          {hasta&&(
            <div style={{marginTop:6,display:"flex",flexDirection:"column",gap:6}}>
              <input value={hasta} onChange={e=>setHasta(e.target.value.toLocaleUpperCase("tr"))} style={{...inputStyle,fontSize:13,color:"#4338ca",background:"#eef0ff",border:"1px solid #a5b4fc"}} placeholder="Hasta adını düzenle..."/>
              <TelInput value={hastaTel} onChange={setHastaTel} style={inputStyle} placeholder="5XX XXX XX XX"/>
              <div style={{display:"flex",gap:6,marginTop:6}}>{["Bayan","Bay"].map(c=><button key={c} onClick={()=>setHastaCinsiyet(c)} style={{...chipStyle(hastaCinsiyet===c),flex:1,fontSize:12}}>{c==="Bayan"?"👩 Bayan":"👨 Bay"}</button>)}</div>
              {hastaTel&&telefonGecerliMi(hastaTel)&&<div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 12px",background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8,marginTop:6}}><span style={{fontSize:12,color:"#888"}}>📞</span><a href={`https://wa.me/90${telefonNormalize(hastaTel)}`} target="_blank" style={{fontSize:14,fontWeight:600,color:"#16a34a",textDecoration:"none"}}>+90 {telefonNormalize(hastaTel)}</a></div>}
            </div>
          )}
          {!hasta&&hastaFiltre.trim().length>=1&&filtreliHastalar.length===0&&(
            <div style={{marginTop:6,display:"flex",flexDirection:"column",gap:6}}>
              {(()=>{
                const benzerler=hastalar.filter(h=>benzerlik(h.ad,hastaFiltre)>=0.6&&benzerlik(h.ad,hastaFiltre)<1).sort((a,b)=>benzerlik(b.ad,hastaFiltre)-benzerlik(a.ad,hastaFiltre)).slice(0,3);
                if(benzerler.length>0) return(
                  <div style={{padding:"8px 10px",background:"#fef3c7",border:"1px solid #f59e0b",borderRadius:8}}>
                    <div style={{fontSize:12,fontWeight:600,color:"#92400e",marginBottom:6}}>⚠️ Benzer isimli hastalar var — yanlışlıkla yeni kayıt oluşturmamak için kontrol edin:</div>
                    {benzerler.map(h=>(
                      <div key={h.id} onClick={()=>{setHasta(h.ad);setHastaId(h.id);setHastaTel(h.tel||"");setHastaCinsiyet(h.cinsiyet||"Bayan");setHastaFiltre("");}} style={{padding:"6px 10px",cursor:"pointer",background:"#fff",borderRadius:6,marginBottom:4,fontSize:13,border:"1px solid #e8e6e0"}}>
                        <strong>{h.ad}</strong>{h.tel&&<span style={{color:"#888",marginLeft:8,fontSize:11}}>{h.tel}</span>}
                      </div>
                    ))}
                  </div>
                );
                return null;
              })()}
              <div style={{fontSize:12,color:"#888",padding:"6px 10px",background:"#fffbeb",border:"1px solid #fcd34d",borderRadius:8}}>"{hastaFiltre}" listede yok — bilgileri girin:</div>
              <TelInput value={hastaTel} onChange={setHastaTel} style={inputStyle}/>
              <div style={{display:"flex",gap:6}}>{["Bayan","Bay"].map(c=><button key={c} onClick={()=>setHastaCinsiyet(c)} style={{...chipStyle(hastaCinsiyet===c),flex:1,fontSize:12}}>{c==="Bayan"?"👩 Bayan":"👨 Bay"}</button>)}</div>
              <button onClick={()=>{setHasta(hastaFiltre.toLocaleUpperCase("tr"));setHastaFiltre("");}} style={{...chipStyle(true),fontSize:12}}>✓ Bu isimle devam et</button>
            </div>
          )}
        </div>
      )}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:14}}>
        <div><Label>Tarih</Label><input type="date" value={tarih} onChange={e=>setTarih(e.target.value)} style={inputStyle}/></div>
        <div><Label>Saat</Label><select value={saat} onChange={e=>setSaat(e.target.value)} style={inputStyle}>{SAATLER.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
      </div>
      <Label>Bölgeler</Label>
      <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:10}}>{bolgeler.map(b=><button key={b} onClick={()=>toggleBolge(b)} style={chipStyle(seciliBolgeler.includes(b))}>{b}</button>)}</div>
      {seciliBolgeler.length>0&&<div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}><div style={{width:12,height:12,borderRadius:3,background:onizlemeRenk.bg}}/><span style={{fontSize:12,color:"#666"}}>{onizlemeRenk.label}</span></div>}
      <div style={{background:"#f7f7f5",borderRadius:10,padding:"10px 14px",marginBottom:14}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:8}}>
          <div>
            <Label>Süre</Label>
            {manuelSure&&seciliBolgeler.length>0&&<div style={{fontSize:11,color:"#f59e0b",marginTop:2}}>✎ Manuel · otomatik: {otomatikSure}dk <button onClick={()=>{setManuelSure(false);setSure(otomatikSure);}} style={{marginLeft:6,fontSize:11,color:"#6366f1",background:"none",border:"none",cursor:"pointer",textDecoration:"underline",padding:0}}>Sıfırla</button></div>}
          </div>
          <SureKontrol sure={sure} setSure={handleSureChange}/>
        </div>
      </div>
      <div style={{marginBottom:14}}><Label>Durum</Label>{aktifRol==="sekreter"?<div style={{...inputStyle,background:"#f5f5f2",color:"#888"}}>{durum} (salt okunur)</div>:<select value={durum} onChange={e=>{setDurum(e.target.value);setManuelSure(false);}} style={inputStyle}>{durumlar.map(d=><option key={d} value={d}>{d}</option>)}</select>}</div>
      <Label>Notlar</Label>
      <textarea value={notlar} onChange={e=>setNotlar(e.target.value)} rows={2} placeholder="Opsiyonel..." style={{...inputStyle,resize:"vertical"}}/>
      <div style={{display:"flex",gap:8,marginTop:16}}>
        <button onClick={submit} disabled={kayitYapiliyor} style={{...btnPrimary,opacity:kayitYapiliyor?0.7:1}}>{kayitYapiliyor?"Kaydediliyor...":duzenleme?"Güncelle":"Randevu Oluştur"}</button>
        <button onClick={onIptal} style={btnSecondary}>İptal</button>
      </div>
    </div>
  );
}

// ── RANDEVU DETAY ────────────────────────────────────────────────────────────
function RandevuDetay({randevu:r,hastalar,randevular,aktifRol,onDuzenle,onDurumGuncelle,onKapat,onSil,onHastaDuzenle,onAnketDurum,onAnketGonder,onBolgeGuncelle,onEpilasyonAc,onSonlandirKasa,showToast}){
  const [durum,setDurum]=useState(r.durum);const [odeme,setOdeme]=useState(r.odeme);
  const [gonderiliyor,setGonderiliyor]=useState(false);
  const hastaKaydi=(hastalar||[]).find(h=>h.ad?.toLowerCase().trim()===r.hasta?.toLowerCase().trim());
  const [hastaEdit,setHastaEdit]=useState(false);
  const [yeniHastaAd,setYeniHastaAd]=useState(r.hasta);
  const [yeniHastaTel,setYeniHastaTel]=useState(r.tel||"");
  const [bolgeEdit,setBolgeEdit]=useState(false);
  const [seciliBolgeler,setSeciliBolgeler]=useState(r.bolgeler||[]);
  const durumlar=r.oda==="alex"?DURUMLAR_ALEX:DURUMLAR_SOPRANO;
  const renk=islemRenk(r.bolgeler,r.oda,r.durum);
  const bolgeListesi=r.oda==="alex"?ALEX_BOLGELER:SOPRANO_BOLGELER;
  function toggleBolge(b){setSeciliBolgeler(prev=>prev.includes(b)?prev.filter(x=>x!==b):[...prev,b]);}
  const yeniSure=seciliBolgeler.reduce((s,b)=>s+(BOLGE_SURELER[b]||10),0);
  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:16}}>
        <div>
          <h2 style={{fontSize:20,fontWeight:600,margin:0}}>{r.hasta}</h2>
          <div style={{display:"flex",alignItems:"center",gap:6,marginTop:4}}><div style={{width:10,height:10,borderRadius:3,background:renk.bg}}/><span style={{fontSize:12,color:"#888"}}>{r.oda==="alex"?"Alex Lazer":"Soprano / Cilt / Forma"}</span></div>
        </div>
        <span style={{background:renk.bg,color:"#fff",fontSize:12,padding:"3px 10px",borderRadius:20,flexShrink:0}}>{r.tarih} · {r.saat}</span>
      </div>
      {hastaEdit&&(
        <div style={{background:"#f7f7f5",borderRadius:10,padding:12,marginBottom:14,border:"1.5px solid #a5b4fc"}}>
          <Label>Hasta Bilgilerini Düzenle</Label>
          <input value={yeniHastaAd} onChange={e=>setYeniHastaAd(e.target.value.toLocaleUpperCase("tr"))} placeholder="Ad Soyad" style={{...inputStyle,marginBottom:8}}/>
          <TelInput value={yeniHastaTel} onChange={setYeniHastaTel} style={{...inputStyle,marginBottom:8}}/>
          <div style={{fontSize:11,color:"#888",marginBottom:8}}>Bu bilgiler hastanın tüm geçmiş/gelecek randevu kayıtlarında da güncellenecek.</div>
          <div style={{display:"flex",gap:8}}>
            <button onClick={()=>onHastaDuzenle(r,yeniHastaAd,yeniHastaTel)} style={btnPrimary}>Kaydet</button>
            <button onClick={()=>{setHastaEdit(false);setYeniHastaAd(r.hasta);setYeniHastaTel(r.tel||"");}} style={btnSecondary}>İptal</button>
          </div>
        </div>
      )}
      <div style={{background:"#f7f7f5",borderRadius:10,padding:12,marginBottom:14}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:6}}>
          <div style={{display:"flex",flexWrap:"wrap",gap:6,flex:1}}>{(bolgeEdit?seciliBolgeler:r.bolgeler||[]).map(b=><span key={b} style={{background:"#e8e6ff",color:"#5b5bd6",fontSize:13,padding:"2px 10px",borderRadius:20}}>{b}</span>)}</div>
          {(aktifRol==="yonetici"||aktifRol==="sekreter"||aktifRol==="sorumlu")&&!bolgeEdit&&<button onClick={()=>{setSeciliBolgeler(r.bolgeler||[]);setBolgeEdit(true);}} style={{...btnSecondary,fontSize:11,padding:"3px 8px",flexShrink:0,marginLeft:8}}>✏️ Düzenle</button>}
        </div>
        {bolgeEdit&&(
          <div style={{marginTop:8,marginBottom:8}}>
            <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:8}}>
              {bolgeListesi.map(b=><button key={b} onClick={()=>toggleBolge(b)} style={{...chipStyle(seciliBolgeler.includes(b)),fontSize:12,padding:"3px 10px"}}>{b}</button>)}
            </div>
            <div style={{fontSize:12,color:"#6366f1",marginBottom:8}}>Yeni süre: <strong>{yeniSure} dk</strong></div>
            <div style={{display:"flex",gap:8}}>
              <button onClick={async()=>{
                if(onBolgeGuncelle) await onBolgeGuncelle(r.id,seciliBolgeler,yeniSure);
                setBolgeEdit(false);
              }} style={{...btnPrimary,fontSize:12,padding:"5px 14px"}}>Kaydet</button>
              <button onClick={()=>{setSeciliBolgeler(r.bolgeler||[]);setBolgeEdit(false);}} style={{...btnSecondary,fontSize:12,padding:"5px 14px"}}>İptal</button>
            </div>
          </div>
        )}
        <div style={{fontSize:13,color:"#888",marginTop:4}}>Süre: <strong>{bolgeEdit?yeniSure:r.sure} dk</strong></div>
        {r.notlar&&<div style={{fontSize:13,color:"#555",marginTop:6,fontStyle:"italic"}}>"{r.notlar}"</div>}
        {r.tel&&<div style={{marginTop:8,display:"flex",alignItems:"center",gap:8,padding:"8px 12px",background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8}}>
          <span style={{fontSize:13,color:"#555"}}>📞 +90 {telefonNormalize(r.tel)}</span>
          <button onClick={()=>{
            const ad=r.hasta||"";
            const gunler=["Pazar","Pazartesi","Salı","Çarşamba","Perşembe","Cuma","Cumartesi"];
            const dt=new Date(r.tarih+"T00:00:00");
            const gun=gunler[dt.getDay()];
            const unvan=r.cinsiyet==="Bay"?"BEY":"HANIM";
            const msg=`🌸 ${ad.toUpperCase()} ${unvan} MERHABALAR,\nDr. Duygu Coşkun Özbakır Kliniği'nden yazıyorum.\n${gun} günü saat ${r.saat}'daki lazer randevunuzu hatırlatmak istedim. 😊\nİşlemlerin planlanan şekilde ilerleyebilmesi için randevu saatinizden 5 dakika önce kliniğimizde olmanızı rica ederiz. Geç kalınması durumunda, sonraki randevuların aksamaması adına işlem süresinde kısıtlama gerekebilir.\nYoğun talep nedeniyle randevu planlamalarımızı düzenli sürdürebilmek adına, randevunuzu koruyabilmemiz için gün sonuna kadar dönüş yapmanızı rica ederiz.\nRandevunuza katılacaksanız "Evet", katılamayacaksanız "Hayır" şeklinde dönüş yapmanız yeterlidir. 😊\nAnlayışınız için teşekkür eder, sağlıklı günler dileriz. 🌸\nDr. Duygu Coşkun Özbakır Kliniği`;
            const ntel=telefonNormalize(r.tel);
            window.open(`https://wa.me/90${ntel}?text=${encodeURIComponent(msg)}`,"_blank");
          }} style={{marginLeft:"auto",background:"#25d366",color:"#fff",border:"none",borderRadius:8,padding:"6px 14px",fontSize:13,fontWeight:600,cursor:"pointer",fontFamily:"inherit"}}>📱 WhatsApp</button>
        </div>}
      </div>
      <Label>Durum</Label>
      {aktifRol==="sekreter"?(
        <div style={{marginBottom:12}}><span style={{...chipStyle(true),cursor:"default",opacity:0.85}}>{durum} (salt okunur)</span></div>
      ):(
        <div style={{display:"flex",gap:6,marginBottom:12,flexWrap:"wrap"}}>{durumlar.map(d=><button key={d} onClick={()=>setDurum(d)} style={chipStyle(durum===d)}>{d}</button>)}</div>
      )}
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <button onClick={()=>{onDurumGuncelle(r.id,durum,odeme);onKapat();}} style={btnPrimary}>Kaydet</button>
        {durum==="Seans"&&onSonlandirKasa&&<button disabled={gonderiliyor} onClick={async()=>{
          setGonderiliyor(true);
          try{
            let gonderilecekBolgeler=r.bolgeler||[];
            let gonderilecekSure=r.sure;
            if(bolgeEdit){
              if(seciliBolgeler.length===0){showToast("En az bir bölge seçin.","error");return;}
              if(onBolgeGuncelle) await onBolgeGuncelle(r.id,seciliBolgeler,yeniSure);
              gonderilecekBolgeler=seciliBolgeler;
              gonderilecekSure=yeniSure;
            }
            if(durum!==r.durum||odeme!==r.odeme) await onDurumGuncelle(r.id,durum,odeme);
            const ok=await onSonlandirKasa({...r,durum,odeme,bolgeler:gonderilecekBolgeler,sure:gonderilecekSure});
            if(ok)onKapat();
          } finally{setGonderiliyor(false);}
        }} style={{...btnPrimary,background:"#16a34a",opacity:gonderiliyor?0.6:1}}>{gonderiliyor?"Gönderiliyor...":r.kasaya_gonderildi?"🔄 Düzelt ve Yeniden Gönder":"✅ Kasaya Gönder"}</button>}
        {(aktifRol==="sekreter"||aktifRol==="yonetici"||aktifRol==="personel"||aktifRol==="sorumlu")&&<button onClick={onDuzenle} style={btnSecondary}>Düzenle</button>}
        {(aktifRol==="sekreter"||aktifRol==="yonetici"||aktifRol==="personel"||aktifRol==="sorumlu")&&<button onClick={()=>setHastaEdit(true)} style={btnSecondary}>👤 Hasta Bilgilerini Düzenle</button>}
        {hastaKaydi&&<button onClick={()=>onEpilasyonAc(hastaKaydi,r)} style={{...btnSecondary,color:"#6366f1",borderColor:"#a5b4fc"}}>📋 Epilasyon Kartı</button>}
        <button onClick={()=>{if(window.confirm("Bu randevu silinecek. Emin misiniz?"))onSil(r.id);}} style={{...btnSecondary,color:"#dc2626",borderColor:"#dc2626"}}>Sil</button>
        <button onClick={onKapat} style={btnSecondary}>Kapat</button>
      </div>
      {/* Anket Bölümü */}
      {(r.bolgeler||[]).some(b=>["Cilt Bakımı","Karbon","Tüy Sarartma","Forma"].includes(b))&&(
        <div style={{marginTop:14,padding:"12px 14px",background:"#fdf4ff",border:"1px solid #e9d5ff",borderRadius:10}}>
          <div style={{fontSize:13,fontWeight:600,color:"#7c3aed",marginBottom:8}}>🌸 Cilt Bakımı Uygulayıcı</div>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <select value={r.uygulayici||""} onChange={async e=>{
              const yeniDeger=e.target.value||null;
              try{
                await sbUpdate("randevular",r.id,{uygulayici:yeniDeger});
                onDurumGuncelle(r.id,r.durum,r.odeme,yeniDeger);
              }catch(err){showToast("Hata: "+err.message,"error");}
            }} style={{padding:"6px 12px",borderRadius:8,border:"1px solid #ddd",fontSize:13,fontWeight:600,color:r.uygulayici==="Meltem"?"#2563eb":"#7c3aed"}}>
              <option value="">Hanife (varsayılan)</option>
              {r.uygulayici==="Meltem"&&<option value="Meltem">Meltem (eski kayıt)</option>}
            </select>
            <span style={{fontSize:13,fontWeight:600,color:r.uygulayici==="Meltem"?"#2563eb":"#7c3aed"}}>👤 {r.uygulayici==="Meltem"?"Meltem":"Hanife"}</span>
          </div>
        </div>
      )}
      {r.durum!=="Gelmedi"&&r.tel&&(
        <div style={{marginTop:14,padding:"12px 14px",background:"#f8faff",border:"1px solid #c7d7f4",borderRadius:10}}>
          <div style={{fontSize:13,fontWeight:600,color:"#3b5bdb",marginBottom:8}}>📋 Memnuniyet Anketi</div>
          {!r.anket_durum&&(
            <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
              <button onClick={()=>{
                const dahaOnceGonderildi=(randevular||[]).some(x=>x.id!==r.id&&x.hasta?.toLowerCase().trim()===r.hasta?.toLowerCase().trim()&&x.anket_durum==="gonderildi");
                if(dahaOnceGonderildi){
                  if(!window.confirm("⚠️ Bu hastaya daha önce anket gönderildi. Yine de göndermek istiyor musunuz?"))return;
                }
                onAnketGonder(r);
              }} style={{...btnPrimary,fontSize:12,padding:"6px 14px",background:"#25d366"}}>📱 Anketi Gönder</button>
            </div>
          )}
          {r.anket_durum==="gonderildi"&&<span style={{fontSize:12,color:"#3b5bdb",fontWeight:500}}>📨 Anket gönderildi</span>}
          {r.anket_durum==="izin_vermedi"&&<span style={{fontSize:12,color:"#e03131",fontWeight:500}}>❌ Hasta izin vermedi</span>}
        </div>
      )}
      {r.durum!=="Gelmedi"&&!r.tel&&(
        <div style={{marginTop:14,padding:"10px 14px",background:"#fff9db",border:"1px solid #ffd43b",borderRadius:10,fontSize:12,color:"#856404"}}>
          ⚠️ Anket göndermek için hastanın telefon numarası gerekli.
        </div>
      )}

      {(r.log||[]).length>0&&(
        <div style={{marginTop:16,borderTop:"1px solid #e8e6e0",paddingTop:12}}>
          <div style={{fontSize:12,fontWeight:600,color:"#999",marginBottom:8,textTransform:"uppercase",letterSpacing:1}}>İşlem Geçmişi</div>
          {(r.log||[]).map((l,i)=><div key={i} style={{display:"flex",gap:10,fontSize:12,color:"#666",marginBottom:4}}><span style={{color:"#aaa",minWidth:40}}>{l.saat}</span><span style={{color:"#6366f1",minWidth:60}}>{l.kullanici}</span><span>{l.islem}</span></div>)}
        </div>
      )}
    </div>
  );
}

// ── EPİLASYON KARTI ──────────────────────────────────────────────────────────
function BolgeSatiri({satir,onDegis,onSil,kilitli}){
  return(
    <div style={{border:"1px solid "+(kilitli?"#c7d2fe":"#e8e6e0"),background:kilitli?"#eef0ff":"#fff",borderRadius:10,padding:"10px 12px",marginBottom:10}}>
      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
        {kilitli&&<span style={{color:"#6366f1",fontSize:13}}>✓</span>}
        <span style={{fontSize:13,fontWeight:600,color:kilitli?"#4338ca":"#333"}}>{satir.bolge}</span>
        {kilitli&&<span style={{fontSize:11,color:"#888",marginLeft:"auto"}}>randevudan geldi</span>}
        {!kilitli&&<button onClick={onSil} style={{marginLeft:"auto",background:"none",border:"none",color:"#dc2626",fontSize:12,cursor:"pointer",fontFamily:"inherit"}}>Kaldır</button>}
      </div>
      <select value={satir.cihaz} onChange={e=>onDegis({...satir,cihaz:e.target.value})} style={{...inputStyle,marginBottom:6,fontSize:13,padding:"7px 8px"}}>
        {EPILASYON_CIHAZLAR.map(c=><option key={c} value={c}>{c}</option>)}
      </select>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:6,marginBottom:6}}>
        <input inputMode="decimal" placeholder="Enerji (j/cm²)" value={satir.enerji} onChange={e=>onDegis({...satir,enerji:e.target.value})} style={{...inputStyle,fontSize:13,padding:"7px 8px"}}/>
        <input inputMode="numeric" placeholder="ms" value={satir.ms} onChange={e=>onDegis({...satir,ms:e.target.value})} style={{...inputStyle,fontSize:13,padding:"7px 8px"}}/>
        <input inputMode="numeric" placeholder="Atım" value={satir.atim} onChange={e=>onDegis({...satir,atim:e.target.value})} style={{...inputStyle,fontSize:13,padding:"7px 8px"}}/>
      </div>
      <div style={{display:"flex",gap:5,marginBottom:6,flexWrap:"wrap"}}>
        {DOKULME_SECENEKLERI.map(d=><button key={d} onClick={()=>onDegis({...satir,dokulme:d})} style={{...chipStyle(satir.dokulme===d),fontSize:11,padding:"5px 10px"}}>{d}</button>)}
      </div>
      <input placeholder="Not (kızarıklık, dökülme durumu...)" value={satir.not} onChange={e=>onDegis({...satir,not:e.target.value})} style={{...inputStyle,fontSize:12,padding:"7px 8px"}}/>
    </div>
  );
}

function YeniSeansForm({randevu,aktifKullanici,aktifRol,onKaydet,onKasayaGonder,onIptal,showToast}){
  const [tarih,setTarih]=useState(randevu?.tarih||today());
  const varsayilanCihaz=randevu?.oda==="alex"?"Alex":"Soprano";
  const [satirlar,setSatirlar]=useState(()=>{
    if(randevu?.bolgeler?.length){
      return randevu.bolgeler.map(b=>({bolge:b,cihaz:varsayilanCihaz,enerji:"",ms:"",atim:"",dokulme:"",not:"",kilitli:true}));
    }
    return [];
  });
  const [ekBolgePicker,setEkBolgePicker]=useState(false);
  const bolgeListesi=randevu?.oda==="alex"?ALEX_BOLGELER:SOPRANO_BOLGELER;
  const [uygulayici,setUygulayici]=useState(aktifRol==="personel"?(aktifKullanici?.login_name||""):"");
  const [personelListesi,setPersonelListesi]=useState([]);
  const [kasaGonderiliyor,setKasaGonderiliyor]=useState(false);
  const [dokulmeAdim,setDokulmeAdim]=useState(null); // {idx, sonraKasa}
  const [notAdim,setNotAdim]=useState(null); // {sonraKasa}
  useEffect(()=>{
    async function yukle(){
      try{
        const p=await sbGet("personel_listesi","select=login_name");
        const isimler=p.map(x=>x.login_name).filter(Boolean);
        setPersonelListesi(isimler.length?isimler:EPILASYON_UYGULAYICI_YEDEK);
      }catch(e){setPersonelListesi(EPILASYON_UYGULAYICI_YEDEK);}
    }
    yukle();
  },[]);

  function satirGuncelle(idx,yeni){setSatirlar(s=>s.map((x,i)=>i===idx?yeni:x));}
  function satirSil(idx){setSatirlar(s=>s.filter((_,i)=>i!==idx));}
  function bolgeEkle(b){setSatirlar(s=>[...s,{bolge:b,cihaz:varsayilanCihaz,enerji:"",ms:"",atim:"",dokulme:"",not:"",kilitli:false}]);setEkBolgePicker(false);}

  function kaydetBasla(kasa){
    if(!uygulayici){showToast("Uygulayıcı seçimi zorunlu.","error");return;}
    if(!satirlar.length)return;
    // Dökülme eksik mi?
    const dokulmeEksikIdx=satirlar.map((s,i)=>(!s.dokulme)?i:null).filter(x=>x!==null);
    if(dokulmeEksikIdx.length>0){
      setDokulmeAdim({idx:dokulmeEksikIdx[0],sonraKasa:kasa});
      return;
    }
    // Not eksik mi?
    const notEksikVar=satirlar.some(s=>!s.not||!s.not.trim());
    if(notEksikVar){
      setNotAdim({sonraKasa:kasa});
      return;
    }
    kasa?kasaGonderTetikle():kaydetTetikle();
  }
  function kaydetTetikle(){onKaydet(satirlar,tarih,uygulayici);}
  async function kasaGonderTetikle(){
    setKasaGonderiliyor(true);
    try{await onKasayaGonder(satirlar,tarih,uygulayici);}finally{setKasaGonderiliyor(false);}
  }

  return(
    <div style={{border:"1px solid #e8e6e0",borderRadius:10,padding:12,marginBottom:14,background:"#fafaf8"}}>
      <Label>Tarih</Label>
      <input type="date" value={tarih} onChange={e=>setTarih(e.target.value)} style={{...inputStyle,marginBottom:10}}/>
      <Label>Uygulayıcı *</Label>
      <select value={uygulayici} onChange={e=>setUygulayici(e.target.value)} style={{...inputStyle,marginBottom:10,border:!uygulayici?"1.5px solid #f59e0b":inputStyle.border}}>
        <option value="">Seçiniz...</option>
        {aktifRol==="personel"&&aktifKullanici?.login_name&&!personelListesi.includes(aktifKullanici.login_name)&&<option value={aktifKullanici.login_name}>{aktifKullanici.login_name}</option>}
        {personelListesi.map(p=><option key={p} value={p}>{p}</option>)}
      </select>
      {satirlar.length===0&&<div style={{color:"#aaa",fontSize:13,marginBottom:8}}>Bölge seçilmedi.</div>}
      {satirlar.map((s,i)=>(
        <BolgeSatiri key={i} satir={s} kilitli={s.kilitli} onDegis={y=>satirGuncelle(i,y)} onSil={()=>satirSil(i)}/>
      ))}
      {!ekBolgePicker?(
        <button onClick={()=>setEkBolgePicker(true)} style={{...btnSecondary,width:"100%",borderStyle:"dashed",marginBottom:12}}>+ Ek bölge işaretle</button>
      ):(
        <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:12}}>
          {bolgeListesi.filter(b=>!satirlar.find(s=>s.bolge===b)).map(b=>(
            <button key={b} onClick={()=>bolgeEkle(b)} style={chipStyle(false)}>{b}</button>
          ))}
        </div>
      )}
      {/* Kaydet akışı: dökülme eksikse adım adım göster */}
      {dokulmeAdim!==null&&(()=>{
        const eksikIdx=satirlar.map((s,i)=>(!s.dokulme)?i:null).filter(x=>x!==null);
        const aktifIdx=eksikIdx.indexOf(dokulmeAdim.idx)!==-1?dokulmeAdim.idx:eksikIdx[0];
        if(aktifIdx==null){
          // Hepsi dolu, not adımına geç
          setTimeout(()=>{
            setDokulmeAdim(null);
            const notEksikVar=satirlar.some(s=>!s.not||!s.not.trim());
            if(notEksikVar){setNotAdim({sonraKasa:dokulmeAdim.sonraKasa});}
            else{dokulmeAdim.sonraKasa?kasaGonderTetikle():kaydetTetikle();}
          },0);
          return null;
        }
        const s=satirlar[aktifIdx];
        return(
        <div style={{background:"#f0f0ff",border:"2px solid #6366f1",borderRadius:10,padding:12,marginBottom:10}}>
          <div style={{fontSize:13,fontWeight:600,color:"#6366f1",marginBottom:2}}>📊 Dökülme oranı — {s.bolge}</div>
          <div style={{fontSize:11,color:"#888",marginBottom:8}}>Bölge {eksikIdx.indexOf(aktifIdx)+1}/{eksikIdx.length}</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            {DOKULME_SECENEKLERI.map(d=>(
              <button key={d} onClick={()=>{
                satirGuncelle(aktifIdx,{...s,dokulme:d});
                const kalanEksik=eksikIdx.filter(i=>i!==aktifIdx);
                if(kalanEksik.length>0){setDokulmeAdim({...dokulmeAdim,idx:kalanEksik[0]});}
                else{
                  setDokulmeAdim(null);
                  // Not kontrolü
                  const guncelSatirlar=satirlar.map((x,i)=>i===aktifIdx?{...x,dokulme:d}:x);
                  const notEksikVar=guncelSatirlar.some(x=>!x.not||!x.not.trim());
                  if(notEksikVar){setNotAdim({sonraKasa:dokulmeAdim.sonraKasa});}
                  else{dokulmeAdim.sonraKasa?kasaGonderTetikle():kaydetTetikle();}
                }
              }} style={{padding:"8px 18px",borderRadius:20,fontSize:13,fontWeight:600,cursor:"pointer",border:"1px solid #ddd",background:"#f9f9f9",color:"#555"}}>{d}</button>
            ))}
          </div>
        </div>);
      })()}

      {/* Not adımı: tüm boş notlar için tek ekran */}
      {notAdim!==null&&(()=>{
        const eksikler=satirlar.map((s,i)=>(!s.not||!s.not.trim())?i:null).filter(x=>x!==null);
        if(eksikler.length===0)return null;
        return(
        <div style={{background:"#fffbeb",border:"2px solid #f59e0b",borderRadius:10,padding:12,marginBottom:10}}>
          <div style={{fontSize:13,fontWeight:600,color:"#b45309",marginBottom:6}}>📝 Not alanı — {eksikler.length} bölge</div>
          {eksikler.map(idx=>{
            const s=satirlar[idx];
            return(
            <div key={idx} style={{marginBottom:6}}>
              <div style={{fontSize:12,fontWeight:600,color:"#6366f1",marginBottom:3}}>{s.bolge}</div>
              <input placeholder="Not yazın..." value={s.not} onChange={e=>satirGuncelle(idx,{...s,not:e.target.value})}
                style={{width:"100%",border:"1px solid #ddd",borderRadius:6,padding:"6px 8px",fontSize:12,boxSizing:"border-box"}}/>
            </div>);
          })}
          <div style={{display:"flex",gap:8,marginTop:8}}>
            <button onClick={()=>{
              eksikler.forEach(idx=>{
                const s=satirlar[idx];
                if(!s.not||!s.not.trim())satirGuncelle(idx,{...s,not:"Problem yok"});
              });
              setNotAdim(null);
              notAdim.sonraKasa?kasaGonderTetikle():kaydetTetikle();
            }} style={{flex:1,padding:"10px",background:"#22c55e",color:"#fff",border:"none",borderRadius:10,fontSize:12,fontWeight:600,cursor:"pointer"}}>✓ Hepsine "Problem yok" yaz</button>
            <button onClick={()=>{
              setNotAdim(null);
              notAdim.sonraKasa?kasaGonderTetikle():kaydetTetikle();
            }} style={{flex:1,padding:"10px",background:"#6366f1",color:"#fff",border:"none",borderRadius:10,fontSize:12,fontWeight:600,cursor:"pointer"}}>Kaydet</button>
          </div>
        </div>);
      })()}

      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <button onClick={()=>kaydetBasla(false)} disabled={!satirlar.length||kasaGonderiliyor||dokulmeAdim!==null||notAdim!==null} style={{...btnPrimary,flex:1,opacity:satirlar.length&&!kasaGonderiliyor?1:0.5}}>Seansı kaydet</button>
        {randevu?.id&&onKasayaGonder&&<button onClick={()=>kaydetBasla(true)} disabled={!satirlar.length||kasaGonderiliyor||dokulmeAdim!==null||notAdim!==null} style={{...btnPrimary,flex:1,background:"#16a34a",opacity:satirlar.length&&!kasaGonderiliyor?1:0.5}}>{kasaGonderiliyor?"Gönderiliyor...":"✅ Kasaya Gönder"}</button>}
        <button onClick={onIptal} disabled={kasaGonderiliyor} style={btnSecondary}>İptal</button>
      </div>
    </div>
  );
}

function EpilasyonKart({hasta,randevu,aktifKullanici,aktifRol,onKapat,onKasayaGonder,showToast}){
  const [yukleniyor,setYukleniyor]=useState(true);
  const [gecmis,setGecmis]=useState(null);
  const [ziyaretler,setZiyaretler]=useState([]);
  const [gecmisForm,setGecmisForm]=useState(false);
  const [gecmisNot,setGecmisNot]=useState("");
  const [gecmisFotolar,setGecmisFotolar]=useState([]);
  const [fotoDuzenleModu,setFotoDuzenleModu]=useState(false);

  async function fotoSil(index){
    if(!window.confirm("Bu fotoğraf silinecek. Emin misiniz?"))return;
    try{
      const yeniListe=gecmisFotolar.filter((_,i)=>i!==index);
      if(gecmis){await sbUpdate("epilasyon_gecmis",gecmis.id,{foto_urls:yeniListe});}
      setGecmisFotolar(yeniListe);
      if(yeniListe.length===0)setFotoDuzenleModu(false);
      showToast("Fotoğraf silindi.");
    }catch(e){showToast("Silme hatası: "+e.message,"error");}
  }
  const [yukleniyorFoto,setYukleniyorFoto]=useState(false);
  const [seansForm,setSeansForm]=useState(false);
  const [duzenlenenBolgeId,setDuzenlenenBolgeId]=useState(null);
  const [duzenSatir,setDuzenSatir]=useState(null);
  const [yeniBolgeZiyaretId,setYeniBolgeZiyaretId]=useState(null);
  const [yeniBolgeSatir,setYeniBolgeSatir]=useState(null);
  const [yeniBolgePicker,setYeniBolgePicker]=useState(false);
  const [acikDetaylar,setAcikDetaylar]=useState({});
  // dökülme/not kontrolleri artık YeniSeansForm içinde kayıt anında yapılıyor

  function duzenlenebilirMi(tarih){
    const gunFarki=Math.round((new Date(today()+"T00:00:00")-new Date(tarih+"T00:00:00"))/86400000);
    return gunFarki>=0&&gunFarki<=1; // sadece aynı gün ya da bir gün sonrasına kadar
  }

  async function ziyaretleriYenile(){
    const z=await sbGet("epilasyon_ziyaretleri",`hasta_id=eq.${hasta.id}&select=*,epilasyon_bolge_uygulamalari(*)&order=tarih.desc`);
    setZiyaretler(z);
  }

  function bolgeDuzenlemeyeAc(b){
    setDuzenlenenBolgeId(b.id);
    setDuzenSatir({
      bolge:b.bolge,cihaz:b.cihaz||"",
      enerji:b.enerji_joule!=null?String(b.enerji_joule):"",
      ms:b.pulse_suresi_ms!=null?String(b.pulse_suresi_ms):"",
      atim:b.atim_sayisi!=null?String(b.atim_sayisi):"",
      dokulme:b.tuy_dokulme_degerlendirmesi||"",
      not:b.not_metni||""
    });
  }

  async function bolgeGuncelle(){
    try{
      const ziyaret=ziyaretler.find(z=>(z.epilasyon_bolge_uygulamalari||[]).some(b=>b.id===duzenlenenBolgeId));
      const eskiBolge=ziyaret?.epilasyon_bolge_uygulamalari.find(b=>b.id===duzenlenenBolgeId);
      if(ziyaret&&ziyaret.tarih!==today()&&eskiBolge){
        const eskiOzet=`${eskiBolge.cihaz||"-"} · ${eskiBolge.enerji_joule??"-"}j/cm² · ${eskiBolge.pulse_suresi_ms??"-"}ms · ${eskiBolge.atim_sayisi??"-"} atım · ${eskiBolge.tuy_dokulme_degerlendirmesi||"-"} · "${eskiBolge.not_metni||""}"`;
        const yeniOzet=`${duzenSatir.cihaz||"-"} · ${duzenSatir.enerji||"-"}j/cm² · ${duzenSatir.ms||"-"}ms · ${duzenSatir.atim||"-"} atım · ${duzenSatir.dokulme||"-"} · "${duzenSatir.not||""}"`;
        try{
          await sbInsert("epilasyon_duzenleme_log",{hasta:hasta.ad,bolge:duzenSatir.bolge,ziyaret_tarihi:ziyaret.tarih,tip:"duzenleme",eski_deger:eskiOzet,yeni_deger:yeniOzet,kullanici:aktifKullanici?.login_name?`${aktifKullanici.login_name} (${ROLLER[aktifRol]})`:ROLLER[aktifRol],kayit_saat:nowTime()});
        }catch(e){/* log tablosu henüz oluşturulmamış olabilir, sessizce geç */}
      }
      await sbUpdate("epilasyon_bolge_uygulamalari",duzenlenenBolgeId,{
        cihaz:duzenSatir.cihaz,
        enerji_joule:duzenSatir.enerji?parseFloat(duzenSatir.enerji):null,
        pulse_suresi_ms:duzenSatir.ms?parseFloat(duzenSatir.ms):null,
        atim_sayisi:duzenSatir.atim?parseInt(duzenSatir.atim):null,
        tuy_dokulme_degerlendirmesi:duzenSatir.dokulme||null,
        not_metni:duzenSatir.not||""
      });
      showToast("Bölge güncellendi.");
      setDuzenlenenBolgeId(null);setDuzenSatir(null);
      await ziyaretleriYenile();
    }catch(e){showToast("Hata: "+e.message,"error");}
  }

  function yeniBolgeFormunuAc(ziyaretId){
    setYeniBolgeZiyaretId(ziyaretId);
    setYeniBolgeSatir({bolge:"",cihaz:"",enerji:"",ms:"",atim:"",dokulme:"",not:""});
    setYeniBolgePicker(true);
  }

  async function yeniBolgeKaydet(){
    if(!yeniBolgeSatir?.bolge){showToast("Önce bölge seçin.","error");return;}
    try{
      const ziyaret=ziyaretler.find(z=>z.id===yeniBolgeZiyaretId);
      if(ziyaret&&ziyaret.tarih!==today()){
        const yeniOzet=`${yeniBolgeSatir.cihaz||"-"} · ${yeniBolgeSatir.enerji||"-"}j/cm² · ${yeniBolgeSatir.ms||"-"}ms · ${yeniBolgeSatir.atim||"-"} atım · ${yeniBolgeSatir.dokulme||"-"} · "${yeniBolgeSatir.not||""}"`;
        try{
          await sbInsert("epilasyon_duzenleme_log",{hasta:hasta.ad,bolge:yeniBolgeSatir.bolge,ziyaret_tarihi:ziyaret.tarih,tip:"yeni_bolge",eski_deger:null,yeni_deger:yeniOzet,kullanici:aktifKullanici?.login_name?`${aktifKullanici.login_name} (${ROLLER[aktifRol]})`:ROLLER[aktifRol],kayit_saat:nowTime()});
        }catch(e){/* log tablosu henüz oluşturulmamış olabilir, sessizce geç */}
      }
      await sbInsert("epilasyon_bolge_uygulamalari",{
        ziyaret_id:yeniBolgeZiyaretId,bolge:yeniBolgeSatir.bolge,cihaz:yeniBolgeSatir.cihaz,
        enerji_joule:yeniBolgeSatir.enerji?parseFloat(yeniBolgeSatir.enerji):null,
        pulse_suresi_ms:yeniBolgeSatir.ms?parseFloat(yeniBolgeSatir.ms):null,
        atim_sayisi:yeniBolgeSatir.atim?parseInt(yeniBolgeSatir.atim):null,
        tuy_dokulme_degerlendirmesi:yeniBolgeSatir.dokulme||null,
        not_metni:yeniBolgeSatir.not||""
      });
      showToast("Bölge eklendi.");
      setYeniBolgeZiyaretId(null);setYeniBolgeSatir(null);setYeniBolgePicker(false);
      await ziyaretleriYenile();
    }catch(e){showToast("Hata: "+e.message,"error");}
  }

  useEffect(()=>{
    let iptal=false;
    async function yukle(){
      setYukleniyor(true);
      try{
        const g=await sbGet("epilasyon_gecmis",`hasta_id=eq.${hasta.id}`);
        if(iptal)return;
        setGecmis(g[0]||null);
        setGecmisNot(g[0]?.gecmis_notu||"");
        setGecmisFotolar(g[0]?.foto_urls||[]);
        const z=await sbGet("epilasyon_ziyaretleri",`hasta_id=eq.${hasta.id}&select=*,epilasyon_bolge_uygulamalari(*)&order=tarih.desc`);
        if(iptal)return;
        setZiyaretler(z);
      }catch(e){showToast("Epilasyon verisi yüklenemedi: "+e.message,"error");}
      finally{if(!iptal)setYukleniyor(false);}
    }
    yukle();
    return()=>{iptal=true;};
  },[hasta.id]);

  async function fotoYukle(dosyalar){
    setYukleniyorFoto(true);
    try{
      const yeniUrller=[];
      for(const f of dosyalar){
        // Supabase Storage dosya yolunda Türkçe/özel karakter kabul etmiyor (400 Bad Request) — güvenli hale getir
        const guvenliAd=f.name
          .replace(/ç/g,"c").replace(/Ç/g,"C").replace(/ğ/g,"g").replace(/Ğ/g,"G")
          .replace(/ı/g,"i").replace(/İ/g,"I").replace(/ö/g,"o").replace(/Ö/g,"O")
          .replace(/ş/g,"s").replace(/Ş/g,"S").replace(/ü/g,"u").replace(/Ü/g,"U")
          .replace(/\s+/g,"_")
          .replace(/[^a-zA-Z0-9._-]/g,"");
        const yol=`${hasta.id}/${Date.now()}_${guvenliAd||"foto.jpg"}`;
        const url=await sbUploadFile(yol,f);
        yeniUrller.push(url);
      }
      const tumFotolar=[...gecmisFotolar,...yeniUrller];
      setGecmisFotolar(tumFotolar);
      if(gecmis){await sbUpdate("epilasyon_gecmis",gecmis.id,{foto_urls:tumFotolar});}
      else{const [ins]=await sbInsert("epilasyon_gecmis",{hasta_id:hasta.id,foto_urls:tumFotolar,gecmis_notu:gecmisNot});setGecmis(ins);}
      showToast("Fotoğraf eklendi.");
    }catch(e){showToast("Yükleme hatası: "+e.message,"error");}
    finally{setYukleniyorFoto(false);}
  }

  async function gecmisNotKaydet(){
    try{
      if(gecmis){await sbUpdate("epilasyon_gecmis",gecmis.id,{gecmis_notu:gecmisNot});}
      else{const [ins]=await sbInsert("epilasyon_gecmis",{hasta_id:hasta.id,foto_urls:gecmisFotolar,gecmis_notu:gecmisNot});setGecmis(ins);}
      showToast("Not kaydedildi.");
      setGecmisForm(false);
    }catch(e){showToast("Hata: "+e.message,"error");}
  }

  async function seansKaydet(satirlar,tarih,uygulayici,formuKapat=true){
    try{
      const [ziyaret]=await sbInsert("epilasyon_ziyaretleri",{hasta_id:hasta.id,randevu_id:randevu?.id||null,tarih,uygulayan_personel:uygulayici});
      for(const s of satirlar){
        await sbInsert("epilasyon_bolge_uygulamalari",{
          ziyaret_id:ziyaret.id,bolge:s.bolge,cihaz:s.cihaz,
          enerji_joule:s.enerji?parseFloat(s.enerji):null,
          pulse_suresi_ms:s.ms?parseFloat(s.ms):null,
          atim_sayisi:s.atim?parseInt(s.atim):null,
          tuy_dokulme_degerlendirmesi:s.dokulme||null,
          not_metni:s.not||""
        });
      }
      showToast("Seans kaydedildi.");
      if(formuKapat)setSeansForm(false);
      const z=await sbGet("epilasyon_ziyaretleri",`hasta_id=eq.${hasta.id}&select=*,epilasyon_bolge_uygulamalari(*)&order=tarih.desc`);
      setZiyaretler(z);
      return true;
    }catch(e){showToast("Hata: "+e.message,"error");return false;}
  }

  async function seansKaydetVeKasayaGonder(satirlar,tarih,uygulayici){
    const kaydedildi=await seansKaydet(satirlar,tarih,uygulayici,false);
    if(!kaydedildi)return false;
    if(!randevu?.id||!onKasayaGonder){
      showToast("Kasaya göndermek için bu kartın bir randevu üzerinden açılması gerekiyor.","error");
      return false;
    }
    const gonderildi=await onKasayaGonder({
      ...randevu,
      hasta:hasta.ad,
      tel:hasta.tel||randevu.tel||"",
      cinsiyet:hasta.cinsiyet||randevu.cinsiyet||null,
      tarih,
      bolgeler:satirlar.map(s=>s.bolge),
    });
    if(gonderildi)setSeansForm(false);
    return gonderildi;
  }

  const toplamSeans=ziyaretler.length;
  const sonZiyaret=ziyaretler[0]?.tarih;

  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div>
          <div style={{fontSize:17,fontWeight:600}}>{hasta.ad}</div>
          {hasta.hasta_id&&<div style={{fontSize:12,color:"#888"}}>ID: #{hasta.hasta_id}</div>}
        </div>
        <button onClick={onKapat} style={btnSecondary}>Kapat</button>
      </div>

      {yukleniyor?<div style={{textAlign:"center",color:"#aaa",padding:20}}>Yükleniyor...</div>:(
        <>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
            <div style={{background:"#f7f7f5",borderRadius:10,padding:"8px 10px"}}>
              <div style={{fontSize:11,color:"#888"}}>Toplam seans</div>
              <div style={{fontSize:17,fontWeight:600}}>{toplamSeans}</div>
            </div>
            <div style={{background:"#f7f7f5",borderRadius:10,padding:"8px 10px"}}>
              <div style={{fontSize:11,color:"#888"}}>Son ziyaret</div>
              <div style={{fontSize:17,fontWeight:600}}>{sonZiyaret||"—"}</div>
            </div>
          </div>

          <div style={{border:"1px solid #e8e6e0",borderRadius:10,padding:12,marginBottom:14}}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8}}>
              <span style={{fontSize:13,fontWeight:600}}>📋 Kağıt karttan geçmiş</span>
              {gecmisFotolar.length>0&&(
                <span onClick={()=>setFotoDuzenleModu(v=>!v)} title="Fotoğrafları düzenle" style={{cursor:"pointer",fontSize:14,padding:"2px 6px",background:fotoDuzenleModu?"#eef0ff":"transparent",borderRadius:6}}>✏️</span>
              )}
            </div>
            {gecmisFotolar.length>0&&(
              <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>
                {gecmisFotolar.map((u,i)=>(
                  <div key={i} style={{position:"relative"}}>
                    <a href={fotoDuzenleModu?undefined:u} target="_blank" rel="noreferrer" onClick={e=>{if(fotoDuzenleModu)e.preventDefault();}}>
                      <img src={u} alt="Kağıt kart" style={{width:56,height:56,objectFit:"cover",borderRadius:8,border:"1px solid #ddd",opacity:fotoDuzenleModu?0.7:1}}/>
                    </a>
                    {fotoDuzenleModu&&(
                      <span onClick={()=>fotoSil(i)} title="Bu fotoğrafı sil" style={{position:"absolute",top:-6,right:-6,background:"#dc2626",color:"#fff",width:20,height:20,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,fontWeight:700,cursor:"pointer",boxShadow:"0 1px 4px rgba(0,0,0,0.3)"}}>✕</span>
                    )}
                  </div>
                ))}
              </div>
            )}
            <label style={{display:"inline-block",padding:"8px 14px",border:"1px dashed #bbb",borderRadius:8,fontSize:12,color:"#666",cursor:"pointer",marginBottom:8}}>
              {yukleniyorFoto?"Yükleniyor...":"📷 Fotoğraf ekle"}
              <input type="file" accept="image/*" capture="environment" multiple style={{display:"none"}} disabled={yukleniyorFoto}
                onChange={e=>{if(e.target.files.length)fotoYukle(Array.from(e.target.files));e.target.value="";}}/>
            </label>
            {gecmisForm?(
              <div>
                <textarea rows={2} value={gecmisNot} onChange={e=>setGecmisNot(e.target.value)} placeholder="Geçmiş notu (örn. 9 seans, Soprano+Alex, iyi yanıt)" style={{...inputStyle,marginBottom:8,resize:"none"}}/>
                <div style={{display:"flex",gap:8}}>
                  <button onClick={gecmisNotKaydet} style={btnPrimary}>Kaydet</button>
                  <button onClick={()=>setGecmisForm(false)} style={btnSecondary}>İptal</button>
                </div>
              </div>
            ):(
              <div onClick={()=>setGecmisForm(true)} style={{fontSize:13,color:gecmisNot?"#333":"#aaa",cursor:"pointer",padding:"6px 0"}}>
                {gecmisNot||"+ Geçmiş notu ekle"}
              </div>
            )}
          </div>

          {/* ── Dijital İşlem Geçmişi (hybrid: ≤3 kayıt → kompakt açık, >3 → tıkla-aç tablo) ── */}
          {ziyaretler.length>0&&(()=>{
            const tumKayitlar=[];
            [...ziyaretler].reverse().forEach(z=>(z.epilasyon_bolge_uygulamalari||[]).forEach((b,bi)=>{
              tumKayitlar.push({b,z,bi,sira:tumKayitlar.length+1});
            }));
            if(tumKayitlar.length===0)return null;
            const azKayit=tumKayitlar.length<=3;
            return(
            <details style={{border:"1px solid #e8e6e0",borderRadius:10,marginBottom:14,background:"#fafaf8"}}>
              <summary style={{padding:"10px 14px",fontSize:14,fontWeight:600,color:"#6366f1",cursor:"pointer",listStyle:"none",display:"flex",alignItems:"center",gap:8}}>
                <span style={{fontSize:16}}>📊</span> Dijital İşlem Geçmişi
                <span style={{fontSize:11,color:"#888",fontWeight:400,marginLeft:"auto"}}>{tumKayitlar.length} kayıt</span>
              </summary>
              <div style={{padding:"0 8px 10px"}}>
                {azKayit?
                  /* ── ≤3 kayıt: İki satırlı kompakt (Seçenek 3) ── */
                  tumKayitlar.map(({b,z,bi,sira})=>(
                    <div key={b.id} style={{background:"#fff",borderRadius:8,border:"1px solid #e8e6e0",padding:"8px 10px",marginBottom:6}}>
                      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                        <div style={{fontSize:12,display:"flex",alignItems:"center",gap:6}}>
                          <span style={{color:"#888",fontWeight:600,width:16}}>{sira}</span>
                          <span style={{fontWeight:600,color:"#6366f1"}}>{b.bolge}</span>
                          <span style={{color:"#999",fontSize:11}}>{b.cihaz||""}</span>
                        </div>
                        <div style={{fontSize:11,color:"#999"}}>{bi===0?z.tarih:""}</div>
                      </div>
                      <div style={{display:"flex",gap:10,marginTop:3,paddingLeft:22,fontSize:11,color:"#666",flexWrap:"wrap"}}>
                        <span>{b.enerji_joule!=null?b.enerji_joule+"j/cm²":"—"}</span>
                        <span>{b.pulse_suresi_ms!=null?b.pulse_suresi_ms+"ms":"—"}</span>
                        <span>{b.atim_sayisi!=null?b.atim_sayisi+" atış":"—"}</span>
                        {b.tuy_dokulme_degerlendirmesi?<span style={{color:"#16a34a",fontWeight:600}}>{b.tuy_dokulme_degerlendirmesi}</span>:<span>—</span>}
                        {bi===0&&z.uygulayan_personel&&<span style={{color:"#6366f1"}}>{z.uygulayan_personel}</span>}
                      </div>
                      {b.not_metni&&<div style={{fontSize:11,color:"#999",marginTop:2,paddingLeft:22,fontStyle:"italic"}}>{b.not_metni}</div>}
                    </div>
                  ))
                :
                  /* ── >3 kayıt: Dar tablo + tıkla-aç detay (Seçenek 2) ── */
                  <div style={{borderRadius:8,border:"1px solid #e8e6e0",overflow:"hidden"}}>
                    <table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
                      <thead>
                        <tr style={{background:"#eee",textAlign:"left"}}>
                          <th style={{padding:"6px 8px",fontWeight:700,borderBottom:"2px solid #ccc",width:30}}>#</th>
                          <th style={{padding:"6px 8px",fontWeight:700,borderBottom:"2px solid #ccc"}}>Tarih</th>
                          <th style={{padding:"6px 8px",fontWeight:700,borderBottom:"2px solid #ccc"}}>Bölge</th>
                          <th style={{padding:"6px 4px",fontWeight:700,borderBottom:"2px solid #ccc",width:24}}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {tumKayitlar.map(({b,z,bi,sira})=>{
                          const acik=acikDetaylar[b.id];
                          return(<React.Fragment key={b.id}>
                            <tr onClick={()=>setAcikDetaylar(p=>({...p,[b.id]:!p[b.id]}))} style={{background:sira%2===0?"#f7f7f5":"#fff",borderBottom:"1px solid #eee",cursor:"pointer"}}>
                              <td style={{padding:"6px 8px",color:"#888",fontWeight:600}}>{sira}</td>
                              <td style={{padding:"6px 8px",whiteSpace:"nowrap"}}>{bi===0?z.tarih:""}</td>
                              <td style={{padding:"6px 8px",fontWeight:600,color:"#6366f1"}}>{b.bolge}</td>
                              <td style={{padding:"6px 4px",textAlign:"center",color:"#999",fontSize:14}}>{acik?"▾":"▸"}</td>
                            </tr>
                            {acik&&(
                              <tr style={{background:"#f0f0ff"}}>
                                <td colSpan={4} style={{padding:"8px 12px"}}>
                                  <div style={{display:"flex",flexWrap:"wrap",gap:8,fontSize:11}}>
                                    <span><b>Cihaz:</b> {b.cihaz||"—"}</span>
                                    <span><b>j/cm²:</b> {b.enerji_joule!=null?b.enerji_joule:"—"}</span>
                                    <span><b>Pulse:</b> {b.pulse_suresi_ms!=null?b.pulse_suresi_ms+"ms":"—"}</span>
                                    <span><b>Atış:</b> {b.atim_sayisi!=null?b.atim_sayisi:"—"}</span>
                                    {b.tuy_dokulme_degerlendirmesi?<span style={{color:"#16a34a",fontWeight:600}}>Dökülme: {b.tuy_dokulme_degerlendirmesi}</span>:<span>Dökülme: —</span>}
                                    {bi===0&&z.uygulayan_personel&&<span style={{color:"#6366f1"}}>{z.uygulayan_personel}</span>}
                                  </div>
                                  {b.not_metni&&<div style={{fontSize:11,color:"#888",marginTop:3,fontStyle:"italic"}}>{b.not_metni}</div>}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>);
                        })}
                      </tbody>
                    </table>
                  </div>
                }
              </div>
            </details>
            );
          })()}

          {!seansForm?(
            <button onClick={()=>setSeansForm(true)} style={{...btnPrimary,width:"100%",marginBottom:14,padding:"12px"}}>+ Yeni seans ekle</button>
          ):(
            <YeniSeansForm randevu={randevu} aktifKullanici={aktifKullanici} aktifRol={aktifRol} onKaydet={seansKaydet} onKasayaGonder={seansKaydetVeKasayaGonder} onIptal={()=>setSeansForm(false)} showToast={showToast}/>
          )}

          <div style={{fontSize:13,fontWeight:600,color:"#555",marginBottom:8}}>Ziyaret Geçmişi</div>
          {ziyaretler.length===0?<div style={{color:"#aaa",fontSize:13,padding:"10px 0"}}>Henüz dijital seans kaydı yok.</div>:
          ziyaretler.map(z=>{
            const editVar=duzenlenebilirMi(z.tarih);
            return(
            <div key={z.id} style={{border:"1px solid #e8e6e0",borderRadius:10,padding:"10px 12px",marginBottom:8}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
                <span style={{fontSize:13,fontWeight:600}}>{z.tarih}</span>
                {z.uygulayan_personel&&<span style={{fontSize:11,color:"#6366f1"}}>👤 {z.uygulayan_personel}</span>}
              </div>
              {(z.epilasyon_bolge_uygulamalari||[]).map(b=>(
                duzenlenenBolgeId===b.id?(
                  <div key={b.id} style={{marginBottom:8}}>
                    <BolgeSatiri satir={duzenSatir} onDegis={setDuzenSatir} onSil={()=>{}} kilitli={false}/>
                    <div style={{display:"flex",gap:8,marginTop:-4,marginBottom:8}}>
                      <button onClick={bolgeGuncelle} style={{...btnPrimary,flex:1,padding:"7px",fontSize:13}}>Kaydet</button>
                      <button onClick={()=>{setDuzenlenenBolgeId(null);setDuzenSatir(null);}} style={{...btnSecondary,padding:"7px 14px",fontSize:13}}>İptal</button>
                    </div>
                  </div>
                ):(
                  <div key={b.id} style={{fontSize:12,color:"#555",marginBottom:4,paddingLeft:8,borderLeft:"2px solid #eee",display:"flex",gap:6,alignItems:"flex-start"}}>
                    <div style={{flex:1}}>
                      <strong>{b.bolge}</strong> · {b.cihaz} {b.enerji_joule?"· "+b.enerji_joule+" j/cm²":""} {b.pulse_suresi_ms?"· "+b.pulse_suresi_ms+"ms":""} {b.atim_sayisi?"· "+b.atim_sayisi+" atım":""}
                      {b.tuy_dokulme_degerlendirmesi&&<span style={{marginLeft:6,background:"#dcfce7",color:"#16a34a",fontSize:10,padding:"1px 6px",borderRadius:10}}>{b.tuy_dokulme_degerlendirmesi}</span>}
                      {b.not_metni&&<div style={{color:"#999",marginTop:2}}>{b.not_metni}</div>}
                    </div>
                    {editVar&&<span onClick={()=>bolgeDuzenlemeyeAc(b)} title="Düzenle" style={{cursor:"pointer",flexShrink:0,fontSize:13}}>✏️</span>}
                  </div>
                )
              ))}
              {editVar&&(
                yeniBolgeZiyaretId===z.id?(
                  yeniBolgePicker?(
                    <div style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:6,marginBottom:6}}>
                      {[...new Set([...ALEX_BOLGELER,...SOPRANO_BOLGELER])].filter(bl=>!(z.epilasyon_bolge_uygulamalari||[]).some(x=>x.bolge===bl)).map(bl=>(
                        <button key={bl} onClick={()=>{setYeniBolgeSatir(s=>({...s,bolge:bl}));setYeniBolgePicker(false);}} style={chipStyle(false)}>{bl}</button>
                      ))}
                    </div>
                  ):(
                    <div style={{marginTop:6}}>
                      <BolgeSatiri satir={yeniBolgeSatir} onDegis={setYeniBolgeSatir} onSil={()=>{setYeniBolgeZiyaretId(null);setYeniBolgeSatir(null);}} kilitli={false}/>
                      <div style={{display:"flex",gap:8,marginTop:-4}}>
                        <button onClick={yeniBolgeKaydet} style={{...btnPrimary,flex:1,padding:"7px",fontSize:13}}>Bölgeyi Kaydet</button>
                        <button onClick={()=>{setYeniBolgeZiyaretId(null);setYeniBolgeSatir(null);}} style={{...btnSecondary,padding:"7px 14px",fontSize:13}}>İptal</button>
                      </div>
                    </div>
                  )
                ):(
                  <button onClick={()=>yeniBolgeFormunuAc(z.id)} style={{...btnSecondary,width:"100%",borderStyle:"dashed",marginTop:6,padding:"7px",fontSize:12}}>+ Bu ziyarete bölge ekle</button>
                )
              )}
            </div>
          );})}
        </>
      )}

      {/* Dökülme/Not kontrolleri artık YeniSeansForm içinde kayıt anında yapılıyor */}
    </div>
  );
}

// ── BEKLEME ──────────────────────────────────────────────────────────────────
function BeklemeListesi({bekleme,aktifRol,showToast,onRandevuyaCevir,onSil,onEkle,onNotGuncelle}){
  const [formAcik,setFormAcik]=useState(false);
  const [ad,setAd]=useState("");const [tel,setTel]=useState("");const [oda,setOda]=useState("alex");
  const [bolgeler,setBolgeler]=useState([]);const [tercihTarih,setTercihTarih]=useState("");
  const [tercihSaat,setTercihSaat]=useState("");const [notlar,setNotlar]=useState("");
  const bolgeListesi=oda==="alex"?ALEX_BOLGELER:SOPRANO_BOLGELER;
  function toggleBolge(b){setBolgeler(prev=>prev.includes(b)?prev.filter(x=>x!==b):[...prev,b]);}
  async function kaydet(){
    if(!ad.trim()||!tel.trim()){showToast("Ad ve telefon zorunlu!","error");return;}
    if(!telefonGecerliMi(tel)){showToast("Başında 0 olmadan 10 hane yazın. Örnek: 5321234567","error");return;}
    await onEkle({ad:ad.trim(),tel:tel.trim(),oda,bolgeler,tercihTarih,tercihSaat,notlar});
    setAd("");setTel("");setOda("alex");setBolgeler([]);setTercihTarih("");setTercihSaat("");setNotlar("");setFormAcik(false);
  }
  const bekleyenler=bekleme.filter(b=>b.durum==="bekliyor");
  const alinanlar=bekleme.filter(b=>b.durum==="randevuAlindi");
  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
        <div><h2 style={{fontSize:18,fontWeight:600,margin:0}}>Bekleme Listesi</h2><p style={{fontSize:13,color:"#888",margin:"4px 0 0"}}>Boşluk çıktığında aramak için hasta bilgilerini kaydedin</p></div>
        <button onClick={()=>setFormAcik(!formAcik)} style={{...btnPrimary,background:formAcik?"#6b7280":"#6366f1"}}>{formAcik?"İptal":"+ Listeye Ekle"}</button>
      </div>
      {formAcik&&(
        <div style={{background:"#fff",border:"1.5px solid #a5b4fc",borderRadius:12,padding:"1.25rem",marginBottom:16}}>
          <div style={{fontSize:14,fontWeight:600,color:"#4338ca",marginBottom:14}}>📋 Yeni Bekleme Kaydı</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
            <div><Label>Ad Soyad *</Label><input value={ad} onChange={e=>setAd(e.target.value.toLocaleUpperCase("tr"))} placeholder="Hasta adı" style={inputStyle}/></div>
            <div><Label>Telefon *</Label><TelInput value={tel} onChange={setTel} style={inputStyle}/></div>
          </div>
          <Label>Oda</Label>
          <div style={{display:"flex",gap:8,marginBottom:12}}>{[["alex","Alex Lazer"],["soprano","Soprano / Cilt / Forma"]].map(([k,l])=><button key={k} onClick={()=>{setOda(k);setBolgeler([]);}} style={chipStyle(oda===k)}>{l}</button>)}</div>
          <Label>İstenen İşlemler</Label>
          <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:12}}>{bolgeListesi.map(b=><button key={b} onClick={()=>toggleBolge(b)} style={chipStyle(bolgeler.includes(b))}>{b}</button>)}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
            <div><Label>Tercih Tarih</Label><input type="date" value={tercihTarih} onChange={e=>setTercihTarih(e.target.value)} style={inputStyle}/></div>
            <div><Label>Tercih Saat</Label><select value={tercihSaat} onChange={e=>setTercihSaat(e.target.value)} style={inputStyle}><option value="">Fark etmez</option>{SAATLER.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
          </div>
          <Label>Not</Label>
          <textarea value={notlar} onChange={e=>setNotlar(e.target.value)} rows={2} style={{...inputStyle,resize:"vertical",marginBottom:12}}/>
          <div style={{display:"flex",gap:8}}><button onClick={kaydet} style={btnPrimary}>Listeye Ekle</button><button onClick={()=>setFormAcik(false)} style={btnSecondary}>İptal</button></div>
        </div>
      )}
      {bekleyenler.length===0&&!formAcik?(<div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2.5rem",textAlign:"center",color:"#aaa"}}><div style={{fontSize:32,marginBottom:8}}>⏳</div><div style={{fontSize:15,fontWeight:500}}>Bekleme listesi boş</div></div>):(
        <>
          {bekleyenler.length>0&&<div style={{marginBottom:16}}><div style={{fontSize:13,fontWeight:600,color:"#92400e",background:"#fef3c7",border:"1px solid #fcd34d",borderRadius:8,padding:"8px 12px",marginBottom:10}}>⏳ {bekleyenler.length} kişi bekliyor</div>{bekleyenler.map((b,i)=><BeklemeKarti key={b.id} b={b} onRandevuyaCevir={onRandevuyaCevir} onSil={onSil} onNotGuncelle={onNotGuncelle} aktifRol={aktifRol} siraNo={i+1}/>)}</div>}
          {alinanlar.length>0&&<div><div style={{fontSize:12,fontWeight:600,color:"#999",textTransform:"uppercase",letterSpacing:1,marginBottom:8}}>Randevu Alınanlar</div>{alinanlar.map(b=><BeklemeKarti key={b.id} b={b} onRandevuyaCevir={onRandevuyaCevir} onSil={onSil} onNotGuncelle={onNotGuncelle} aktifRol={aktifRol}/>)}</div>}
        </>
      )}
    </div>
  );
}
function BeklemeKarti({b,onRandevuyaCevir,onSil,onNotGuncelle,aktifRol,siraNo}){
  const [notDuzenle,setNotDuzenle]=useState(false);
  const [notTaslak,setNotTaslak]=useState(b.notlar||"");
  const alindi=b.durum==="randevuAlindi";
  const tel=b.tel;const tercihTarih=b.tercihTarih||b.tercih_tarih;const tercihSaat=b.tercihSaat||b.tercih_saat;
  const kayitTarih=b.kayitTarih||b.kayit_tarih||"";
  const kayitTarihFormatli=kayitTarih?new Date(kayitTarih+"T00:00:00").toLocaleDateString("tr-TR",{day:"numeric",month:"long",year:"numeric"}):"";
  return(
    <div style={{background:"#fff",border:`1px solid ${alindi?"#bbf7d0":"#e8e6e0"}`,borderRadius:12,padding:"14px 16px",marginBottom:8,opacity:alindi?0.75:1}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10}}>
        <div style={{flex:1}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}>
            {!alindi&&siraNo&&<span style={{background:"#6366f1",color:"#fff",fontSize:12,fontWeight:700,width:24,height:24,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>{siraNo}</span>}
            <span style={{fontWeight:600,fontSize:15}}>{b.ad}</span>
            <span style={{background:alindi?"#dcfce7":"#fef3c7",color:alindi?"#166534":"#92400e",fontSize:11,padding:"2px 8px",borderRadius:20,fontWeight:500}}>{alindi?"✓ Randevu Alındı":`📅 ${kayitTarihFormatli} tarihinde bekleme listesine eklendi`}</span>
          </div>
          <div style={{fontSize:13,color:"#555",marginBottom:6}}>📞 <a href={`tel:${tel}`} style={{color:"#6366f1",textDecoration:"none",fontWeight:500}}>{tel}</a><span style={{color:"#ccc",margin:"0 8px"}}>|</span>{b.oda==="alex"?"Alex Lazer":"Soprano/Cilt/Forma"}</div>
          {b.bolgeler?.length>0&&<div style={{display:"flex",flexWrap:"wrap",gap:4,marginBottom:6}}>{b.bolgeler.map(bl=><span key={bl} style={{background:"#eef0ff",color:"#4338ca",fontSize:12,padding:"2px 8px",borderRadius:20}}>{bl}</span>)}</div>}
          <div style={{fontSize:12,display:"flex",gap:12,flexWrap:"wrap",alignItems:"center"}}>
            {tercihTarih&&<span style={{color:"#dc2626",fontWeight:700}}>📅 {tercihTarih}{tercihSaat?` ${tercihSaat}`:""}</span>}
            {!notDuzenle&&b.notlar&&<span style={{color:"#dc2626",fontWeight:700}}>💬 {b.notlar}</span>}
          </div>
          {notDuzenle&&(
            <div style={{marginTop:8,display:"flex",gap:8,alignItems:"flex-start"}}>
              <textarea value={notTaslak} onChange={e=>setNotTaslak(e.target.value)} rows={2} placeholder="Not ekle..." style={{...inputStyle,resize:"vertical",flex:1}}/>
              <div style={{display:"flex",flexDirection:"column",gap:6}}>
                <button onClick={async()=>{await onNotGuncelle(b.id,notTaslak.trim());setNotDuzenle(false);}} style={{...btnPrimary,fontSize:12,padding:"6px 12px",whiteSpace:"nowrap"}}>Kaydet</button>
                <button onClick={()=>{setNotTaslak(b.notlar||"");setNotDuzenle(false);}} style={{...btnSecondary,fontSize:12,padding:"6px 12px",whiteSpace:"nowrap"}}>İptal</button>
              </div>
            </div>
          )}
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:6,flexShrink:0}}>
          {!alindi&&aktifRol!=="personel"&&<button onClick={()=>onRandevuyaCevir(b)} style={{...btnPrimary,fontSize:12,padding:"7px 12px",whiteSpace:"nowrap"}}>📅 Randevuya Çevir</button>}
          <button onClick={()=>setNotDuzenle(v=>!v)} style={{...btnSecondary,fontSize:12,padding:"6px 12px",whiteSpace:"nowrap"}}>✏️ Düzenle</button>
          {aktifRol!=="personel"&&<button onClick={()=>onSil(b.id)} style={{...btnSecondary,fontSize:12,padding:"6px 12px",color:"#dc2626",borderColor:"#fca5a5"}}>Sil</button>}
        </div>
      </div>
    </div>
  );
}

// ── HASTALAR ─────────────────────────────────────────────────────────────────
const BILDIRIM_TAKIP_BASLANGIC="2026-07-16"; // Bu tarihten önceki eksik işaretlemeler artık bildirime dahil edilmiyor (birikmiş eski kayıtları temizlemek için)
const EPILASYON_UYARI_BASLANGIC="2026-07-20"; // Pazartesi — personel bu haftayı epilasyon kartı doldurmaya alışmak için kullansın, bu tarihten itibaren eksik kart da kırmızı çerçeveye dahil olsun
function BildirimlerSekme({randevular,hastalar,aktifRol,onRandevuTikla,onEpilasyonAc}){
  const bugun=today();
  const durumEksik=randevular
    .filter(r=>r.tarih<=bugun&&r.tarih>=BILDIRIM_TAKIP_BASLANGIC&&!(r.log||[]).some(l=>l.islem?.includes("Durum:"))&&bildirimGorunurMu(r,aktifRol))
    .sort((a,b)=>a.tarih.localeCompare(b.tarih)||a.saat.localeCompare(b.saat));

  const [epilasyonEksik,setEpilasyonEksik]=useState([]);
  const [yukleniyor,setYukleniyor]=useState(true);

  useEffect(()=>{
    let iptal=false;
    async function yukle(){
      setYukleniyor(true);
      const adaylar=randevular.filter(r=>r.tarih<=bugun&&r.tarih>=BILDIRIM_TAKIP_BASLANGIC&&r.durum!=="Gelmedi");
      const adlar=[...new Set(adaylar.map(r=>r.hasta?.toLowerCase().trim()).filter(Boolean))];
      const idMap={};
      hastalar.forEach(h=>{const k=h.ad?.toLowerCase().trim();if(k&&adlar.includes(k))idMap[k]=h.id;});
      const idler=[...new Set(Object.values(idMap))];
      if(idler.length===0){if(!iptal){setEpilasyonEksik([]);setYukleniyor(false);}return;}
      try{
        const ziyaretler=await sbGet("epilasyon_ziyaretleri",`hasta_id=in.(${idler.join(",")})&select=hasta_id`);
        if(iptal)return;
        const doluSet=new Set(ziyaretler.map(z=>z.hasta_id));
        const eksikAdSeti=new Set(Object.entries(idMap).filter(([ad,id])=>!doluSet.has(id)).map(([ad])=>ad));
        const eksikRandevular=adaylar.filter(r=>eksikAdSeti.has(r.hasta?.toLowerCase().trim()));
        const map=new Map();
        eksikRandevular.forEach(r=>{
          const k=r.hasta?.toLowerCase().trim();
          if(!map.has(k)||r.tarih>map.get(k).tarih)map.set(k,r);
        });
        setEpilasyonEksik([...map.values()].filter(r=>bildirimGorunurMu(r,aktifRol)).sort((a,b)=>a.tarih.localeCompare(b.tarih)));
      }catch(e){if(!iptal)setEpilasyonEksik([]);}
      if(!iptal)setYukleniyor(false);
    }
    yukle();
    return()=>{iptal=true;};
  },[randevular,hastalar]);

  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>🔔 Bildirimler</h2>
      {(aktifRol==="yonetici"||aktifRol==="sorumlu")&&(
        <div style={{fontSize:12,color:"#888",background:"#f7f7f5",border:"1px solid #e8e6e0",borderRadius:8,padding:"8px 12px",marginBottom:16}}>
          ℹ️ Burada sadece saat 18:00'dan sonra, işlem bitişinin üzerinden 1.5 saat geçmiş hâlâ tamamlanmamış kayıtlar ile önceki günden kalan eksikler gösterilir. Erken saatlerdeki eksikler önce Uygulayıcı'ya görünür.
        </div>
      )}

      <div style={{marginBottom:20}}>
        <div style={{fontSize:14,fontWeight:600,color:"#b45309",marginBottom:8}}>⏳ Durum İşaretlenmemiş ({durumEksik.length})</div>
        {durumEksik.length===0?(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.5rem",textAlign:"center",color:"#aaa",fontSize:13}}>Hepsi işaretlenmiş 👍</div>
        ):(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
            {durumEksik.map((r,i)=>(
              <div key={r.id} onClick={()=>onRandevuTikla(r)} style={{padding:"10px 16px",borderBottom:i<durumEksik.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center",cursor:"pointer",gap:10}}>
                <div>
                  <div style={{fontWeight:500,fontSize:13}}>{r.hasta}</div>
                  <div style={{fontSize:12,color:"#888"}}>{r.tarih} · {r.saat} · {r.oda==="alex"?"Alex":"Soprano"}</div>
                </div>
                <span style={{fontSize:11,color:"#b45309",background:"#fef3c7",padding:"2px 8px",borderRadius:20,flexShrink:0,whiteSpace:"nowrap"}}>İşaretlenmedi</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <div style={{fontSize:14,fontWeight:600,color:"#6366f1",marginBottom:8}}>📋 Epilasyon Kartı Eksik ({yukleniyor?"…":epilasyonEksik.length})</div>
        {yukleniyor?(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.5rem",textAlign:"center",color:"#aaa",fontSize:13}}>Kontrol ediliyor...</div>
        ):epilasyonEksik.length===0?(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.5rem",textAlign:"center",color:"#aaa",fontSize:13}}>Hepsi tamam 👍</div>
        ):(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
            {epilasyonEksik.map((r,i)=>{
              const hastaKaydi=hastalar.find(h=>h.ad?.toLowerCase().trim()===r.hasta?.toLowerCase().trim());
              return(
                <div key={r.id} onClick={()=>hastaKaydi&&onEpilasyonAc(hastaKaydi,r)} style={{padding:"10px 16px",borderBottom:i<epilasyonEksik.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center",cursor:"pointer",gap:10}}>
                  <div>
                    <div style={{fontWeight:500,fontSize:13}}>{r.hasta}</div>
                    <div style={{fontSize:12,color:"#888"}}>Son randevu: {r.tarih} · {r.oda==="alex"?"Alex":"Soprano"}</div>
                  </div>
                  <span style={{fontSize:11,color:"#6366f1",background:"#eef0ff",padding:"2px 8px",borderRadius:20,flexShrink:0,whiteSpace:"nowrap"}}>Kart eksik</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function HastalarSekme({hastalar,hastaEkleDB,hastaGuncelle,aktifRol,showToast,randevular,silLog,onRandevuDuzenle,onRandevuSil,onEpilasyonAc}){
  const [filtre,setFiltre]=useState("");
  const [form,setForm]=useState(null);
  const [seciliHasta,setSeciliHasta]=useState(null);
  const [duzenAd,setDuzenAd]=useState("");
  const [duzenTel,setDuzenTel]=useState("");
  const [duzenCinsiyet,setDuzenCinsiyet]=useState("Bayan");
  const [gelmedPopup,setGelmedPopup]=useState(false);
  const [ad,setAd]=useState("");const [tel,setTel]=useState("");const [cinsiyet,setCinsiyet]=useState("Bayan");const [hastaIlkKez,setHastaIlkKez]=useState(false);
  const _tf=telefonNormalize(filtre);
  const filtreliHastalarTum=filtre.trim().length>=1?hastalar.filter(h=>(h.ad||"").toLocaleLowerCase("tr").includes(filtre.toLocaleLowerCase("tr"))||(_tf.length>=2&&telefonNormalize(h.tel).includes(_tf))||h.hasta_id?.includes(filtre)):[];
  const filtreliHastalar=filtreliHastalarTum.slice(0,30);
  async function kaydet(){if(!ad.trim())return;if(tel.trim()&&!telefonGecerliMi(tel)){showToast("Başında 0 olmadan 10 hane yazın. Örnek: 5321234567","error");return;}await hastaEkleDB(ad.trim(),tel.trim(),cinsiyet,hastaIlkKez);showToast("Hasta eklendi.");setForm(null);setAd("");setTel("");setCinsiyet("Bayan");setHastaIlkKez(false);}

  const hastaRandevular=seciliHasta?randevular.filter(r=>r.hasta?.toLowerCase().trim()===seciliHasta.ad?.toLowerCase().trim()).sort((a,b)=>a.tarih>b.tarih?1:-1):[];
  const gelmedListesi=hastaRandevular.filter(r=>r.durum==="Gelmedi"&&r.tarih>=GELMEDI_TAKIP_BASLANGIC);
  // "Haber verdi": SADECE randevu günü aynı gün silinen ya da aynı gün başka tarihe alınan durumlar
  const ayniGunSilinen=seciliHasta?silLog.filter(s=>{
    const ad=s.hasta?.toLowerCase().trim()===seciliHasta.ad?.toLowerCase().trim();
    const rt=s.randevuTarih||s.randevu_tarih, st=s.silTarih||s.sil_tarih;
    return ad&&rt&&st&&rt===st;
  }):[];
  const ayniGunErtelenen=hastaRandevular.flatMap(r=>(r.log||[]).filter(l=>l.islem?.startsWith("AYNI_GUN_ERTELEME")).map(l=>({...l,rid:r.id})));
  const haberVerdiListesi=[...ayniGunSilinen,...ayniGunErtelenen];
  const bugun=today();
  const gecmis=hastaRandevular.filter(r=>r.tarih<bugun);
  const gelecek=hastaRandevular.filter(r=>r.tarih>=bugun);

  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <h2 style={{fontSize:18,fontWeight:600}}>Hasta Listesi ({hastalar.length})</h2>
        {(aktifRol==="sekreter"||aktifRol==="yonetici")&&<button onClick={()=>{setForm("yeni");setAd("");setTel("");setCinsiyet("Bayan");setHastaIlkKez(false);setSeciliHasta(null);}} style={btnPrimary}>+ Yeni Hasta</button>}
      </div>
      <input value={filtre} onChange={e=>setFiltre(e.target.value)} placeholder="İsim, ID veya telefon ile ara..." style={{...inputStyle,marginBottom:12}}/>
      {form==="yeni"&&(
        <div style={{background:"#fff",border:"1px solid #e0ddd5",borderRadius:10,padding:14,marginBottom:12}}>
          <input value={ad} onChange={e=>setAd(e.target.value.toLocaleUpperCase("tr"))} placeholder="Ad Soyad *" style={{...inputStyle,marginBottom:8}}/>
          <TelInput value={tel} onChange={setTel} style={{...inputStyle,marginBottom:8}}/>
          <div style={{display:"flex",gap:6,marginBottom:10}}>
            {["Bayan","Bay"].map(c=><button key={c} onClick={()=>setCinsiyet(c)} style={{...chipStyle(cinsiyet===c),flex:1}}>{c==="Bayan"?"👩 Bayan":"👨 Bay"}</button>)}
          </div>
          <div style={{marginBottom:10}}>
            <button onClick={()=>setHastaIlkKez(v=>!v)} style={{...chipStyle(hastaIlkKez),fontSize:12,background:hastaIlkKez?"#dbeafe":undefined,color:hastaIlkKez?"#2563eb":undefined,border:hastaIlkKez?"1.5px solid #93c5fd":undefined}}>🆕 Yeni Hasta {hastaIlkKez?"✓":""}</button>
          </div>
          <div style={{display:"flex",gap:8}}><button onClick={kaydet} style={btnPrimary}>Kaydet</button><button onClick={()=>setForm(null)} style={btnSecondary}>İptal</button></div>
        </div>
      )}

      {seciliHasta?(
        <div>
          <button onClick={()=>setSeciliHasta(null)} style={{...btnSecondary,marginBottom:12,fontSize:13}}>← Listeye Dön</button>
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.25rem",marginBottom:14}}>
            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12,flexWrap:"wrap"}}>
              <button onClick={()=>setGelmedPopup(true)} style={{background:gelmedListesi.length>=2?"#dc2626":"#f0f0ed",color:gelmedListesi.length>=2?"#fff":"#666",border:"none",borderRadius:20,padding:"6px 14px",fontSize:12,fontWeight:700,cursor:"pointer"}}>
                🚫 Gelmedi: {gelmedListesi.length}
              </button>
              {haberVerdiListesi.length>0&&(
                <span onClick={()=>setGelmedPopup(true)} style={{fontSize:11,color:"#2563eb",background:"#eff6ff",borderRadius:20,padding:"5px 12px",fontWeight:600,cursor:"pointer"}}>
                  📞 {haberVerdiListesi.length}
                </span>
              )}
            </div>
            <div style={{fontSize:15,fontWeight:600,marginBottom:12,color:"#333"}}>Hasta Bilgileri</div>
            <input value={duzenAd} onChange={e=>setDuzenAd(e.target.value.toLocaleUpperCase("tr"))} style={{...inputStyle,marginBottom:8}}/>
            <TelInput value={duzenTel} onChange={setDuzenTel} style={{...inputStyle,marginBottom:8}}/>
            <div style={{display:"flex",gap:6,marginBottom:12}}>
              {["Bayan","Bay"].map(c=><button key={c} onClick={()=>setDuzenCinsiyet(c)} style={{...chipStyle(duzenCinsiyet===c),flex:1}}>{c==="Bayan"?"👩 Bayan":"👨 Bay"}</button>)}
            </div>
            {seciliHasta.hasta_id&&<div style={{fontSize:12,color:"#888",marginBottom:8}}>ID: <strong>#{seciliHasta.hasta_id}</strong></div>}
            <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
              <button onClick={async()=>{
                if(!duzenAd.trim()){showToast("Ad soyad boş olamaz.","error");return;}
                const ok=await hastaGuncelle(seciliHasta,duzenAd.trim(),duzenTel.trim(),duzenCinsiyet);
                if(ok)setSeciliHasta(prev=>({...prev,ad:duzenAd.trim(),tel:duzenTel.trim(),cinsiyet:duzenCinsiyet}));
              }} style={btnPrimary}>Kaydet</button>
              <button onClick={()=>setSeciliHasta(null)} style={btnSecondary}>İptal</button>
              <button onClick={()=>onEpilasyonAc(seciliHasta)} style={{...btnSecondary,color:"#6366f1",borderColor:"#a5b4fc",marginLeft:"auto"}}>📋 Epilasyon Kartı</button>
            </div>
          </div>

          {gelmedPopup&&(
            <div onClick={()=>setGelmedPopup(false)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.25)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",paddingTop:"12vh"}}>
              <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:14,padding:16,width:320,maxHeight:"60vh",overflowY:"auto",boxShadow:"0 10px 40px rgba(0,0,0,0.3)"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                  <span style={{fontWeight:700,fontSize:14}}>{seciliHasta.ad}</span>
                  <span onClick={()=>setGelmedPopup(false)} style={{cursor:"pointer",color:"#999",fontSize:16,padding:"0 4px"}}>✕</span>
                </div>
                <div style={{fontSize:12,fontWeight:700,color:"#dc2626",marginBottom:6}}>🚫 Gelmedi ({gelmedListesi.length})</div>
                {gelmedListesi.length===0?(
                  <div style={{fontSize:12,color:"#aaa",marginBottom:12}}>Kayıt yok (16 Temmuz 2026 sonrası).</div>
                ):gelmedListesi.map(r=>(
                  <div key={r.id} style={{fontSize:12,padding:"6px 8px",background:"#fef2f2",borderRadius:6,marginBottom:4}}>{r.tarih} · {r.saat} · {r.oda==="alex"?"Alex":"Soprano"}</div>
                ))}
                <div style={{fontSize:12,fontWeight:700,color:"#2563eb",marginTop:12,marginBottom:6}}>📞 Randevu Günü Haber Verdi ({haberVerdiListesi.length})</div>
                {haberVerdiListesi.length===0?(
                  <div style={{fontSize:12,color:"#aaa"}}>Kayıt yok.</div>
                ):haberVerdiListesi.map((s,i)=>{
                  const silmeMi=s.randevu_tarih!==undefined||s.randevuTarih!==undefined;
                  if(silmeMi){
                    return(
                      <div key={"s"+(s.id??i)} style={{fontSize:12,padding:"6px 8px",background:"#eff6ff",borderRadius:6,marginBottom:4}}>
                        {s.randevuTarih||s.randevu_tarih} · {s.randevuSaat||s.randevu_saat} · {s.oda==="alex"?"Alex":"Soprano"} · aynı gün silindi
                      </div>
                    );
                  }
                  const esk=s.islem.match(/AYNI_GUN_ERTELEME: (.+) → (.+)/);
                  return(
                    <div key={"e"+s.rid+i} style={{fontSize:12,padding:"6px 8px",background:"#eff6ff",borderRadius:6,marginBottom:4}}>
                      {esk?.[1]} · aynı gün başka tarihe alındı ({esk?.[2]})
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {gelecek.length>0&&(
            <div style={{marginBottom:14}}>
              <div style={{fontSize:13,fontWeight:600,color:"#16a34a",marginBottom:8}}>📅 Gelecek Randevular ({gelecek.length})</div>
              {gelecek.map(r=>(
                <div key={r.id} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:10,padding:"10px 14px",marginBottom:6,display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
                  <div>
                    <div style={{fontWeight:500,fontSize:14}}>{r.tarih} · {r.saat}</div>
                    <div style={{fontSize:12,color:"#666"}}>{r.oda==="alex"?"🟢 Alex":"🟣 Soprano"} · {r.sure}dk · {r.durum}</div>
                    {r.bolgeler?.length>0&&<div style={{fontSize:11,color:"#aaa"}}>{r.bolgeler.join(" · ")}</div>}
                  </div>
                  <div style={{display:"flex",gap:6,flexShrink:0}}>
                    <button onClick={()=>onRandevuDuzenle(r)} style={{...btnSecondary,fontSize:12,padding:"5px 12px"}}>Düzenle</button>
                    <button onClick={()=>{if(window.confirm("Bu randevu silinecek. Emin misiniz?"))onRandevuSil(r.id);}} style={{...btnSecondary,fontSize:12,padding:"5px 12px",color:"#dc2626",borderColor:"#dc2626"}}>Sil</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {gecmis.length>0&&(
            <div>
              <div style={{fontSize:13,fontWeight:600,color:"#888",marginBottom:8}}>🕐 Geçmiş Randevular ({gecmis.length})</div>
              {gecmis.slice().reverse().map(r=>(
                <div key={r.id} style={{background:"#f7f7f5",border:"1px solid #f0f0ec",borderRadius:10,padding:"10px 14px",marginBottom:6,display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,opacity:0.8}}>
                  <div>
                    <div style={{fontWeight:500,fontSize:14,color:"#666"}}>{r.tarih} · {r.saat}</div>
                    <div style={{fontSize:12,color:"#888"}}>{r.oda==="alex"?"🟢 Alex":"🟣 Soprano"} · {r.sure}dk · {r.durum}</div>
                    {r.bolgeler?.length>0&&<div style={{fontSize:11,color:"#bbb"}}>{r.bolgeler.join(" · ")}</div>}
                  </div>
                  <button onClick={()=>{if(window.confirm("Bu randevu silinecek. Emin misiniz?"))onRandevuSil(r.id);}} style={{...btnSecondary,fontSize:12,padding:"5px 12px",color:"#dc2626",borderColor:"#dc2626",flexShrink:0}}>Sil</button>
                </div>
              ))}
            </div>
          )}

          {hastaRandevular.length===0&&<div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2rem",textAlign:"center",color:"#aaa"}}>Bu hastanın randevusu bulunamadı.</div>}
        </div>
      ):(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
          {filtreliHastalar.length===0&&filtre.trim().length>=1&&<div style={{padding:20,color:"#aaa",textAlign:"center"}}>Hasta bulunamadı.</div>}
          {filtreliHastalar.length===0&&filtre.trim().length===0&&<div style={{padding:20,color:"#aaa",textAlign:"center"}}>Aramak için isim, telefon veya ID yazın.</div>}
          {filtreliHastalarTum.length>30&&<div style={{padding:"8px 16px",fontSize:12,color:"#6366f1",background:"#eef0ff",textAlign:"center"}}>{filtreliHastalarTum.length} sonuçtan ilk 30 gösteriliyor — daraltmak için yazmaya devam edin.</div>}
          {filtreliHastalar.map((h,i)=>(
            <div key={h.id} onClick={()=>{setSeciliHasta(h);setDuzenAd(h.ad);setDuzenTel(h.tel||"");setDuzenCinsiyet(h.cinsiyet||"Bayan");}} style={{padding:"12px 16px",borderBottom:i<filtreliHastalar.length-1?"1px solid #f0f0ec":"none",display:"flex",alignItems:"center",justifyContent:"space-between",cursor:"pointer"}}
              onMouseEnter={e=>e.currentTarget.style.background="#f7f7f5"}
              onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
              <div>
                <div style={{fontWeight:500,fontSize:14}}>{h.ad}</div>
                <div style={{fontSize:12,color:"#999",display:"flex",gap:8}}>
                  {h.tel&&<span>{h.tel}</span>}
                  {h.cinsiyet&&<span>{h.cinsiyet==="Bay"?"👨":"👩"} {h.cinsiyet}</span>}
                </div>
              </div>
              <div style={{display:"flex",alignItems:"center",gap:8}}>
                {h.hasta_id&&<span style={{background:"#6366f1",color:"#fff",fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:20}}>#{h.hasta_id}</span>}
                <span style={{color:"#ccc",fontSize:18}}>›</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── RAPOR ────────────────────────────────────────────────────────────────────

// ── DASHBOARD ─────────────────────────────────────────────────────────────────
function DashboardSekme({randevular,bloklar,bekleme,setSeciliTarih,setAktifSekme,onYeniRandevu}){
  const bugun=today();
  const [offset,setOffset]=useState(0);
  const seciliGun=addDays(bugun,offset);

  function gunBoslukBul(tarih){
    const sonuc={alex:[],soprano:[]};
    ["alex","soprano"].forEach(oda=>{
      const gunR=randevular.filter(r=>r.oda===oda&&r.tarih===tarih).sort((a,b)=>timeToMin(a.saat)-timeToMin(b.saat));
      const gunB=bloklar.filter(b=>b.oda===oda&&b.tarih===tarih);
      const mesgul=[...gunR.map(r=>({b:timeToMin(r.saat),e:timeToMin(r.saat)+r.sure})),...gunB.map(b=>({b:timeToMin(b.saat),e:timeToMin(b.saat)+b.sure}))].sort((a,b)=>a.b-b.b);
      // Pazar günü ise boşluk gösterme
      if(new Date(tarih+"T00:00:00").getDay()===0) return;
      let imlec=odaBaslangicSaat(tarih);
      const kapanis=odaKapanisSaat(oda,tarih);
      mesgul.forEach(m=>{
        if(m.b>imlec+5){sonuc[oda].push({saat:minToTime(imlec),dk:m.b-imlec});}
        imlec=Math.max(imlec,m.e);
      });
      if(imlec<kapanis-5) sonuc[oda].push({saat:minToTime(imlec),dk:kapanis-imlec});
    });
    return sonuc;
  }

  const gunBosluk=gunBoslukBul(seciliGun);

  const bekleyenler=bekleme.filter(b=>b.durum==="bekliyor");
  const tumBosluklar7=Array.from({length:7},(_,i)=>addDays(bugun,i))
    .filter(t=>new Date(t+"T00:00:00").getDay()!==0)
    .flatMap(t=>[
      ...gunBoslukBul(t).alex.map(s=>({tarih:t,oda:"alex",...s})),
      ...gunBoslukBul(t).soprano.map(s=>({tarih:t,oda:"soprano",...s}))
    ]);

  // Haftalık doluluk
  const haftaGunleri=Array.from({length:7},(_,i)=>addDays(bugun,i));
  const haftaDoluluk=haftaGunleri.map(t=>{
    const gunR=randevular.filter(r=>r.tarih===t&&r.durum!=="Gelmedi");
    const toplamDk=gunR.reduce((s,r)=>s+r.sure,0);
    const kapasite=2*(20-9)*60;
    return {tarih:t,yuzde:Math.min(100,Math.round(toplamDk/kapasite*100))};
  });

  const gunAdi=offset===0?"Bugün":offset===1?"Yarın":formatDate(seciliGun);

  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>📅 Boş Randevular</h2>

      {/* Günlük Boşluklar - Kaydırılabilir */}
      <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.25rem",marginBottom:16}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
          <button onClick={()=>setOffset(o=>Math.max(0,o-1))} disabled={offset===0} style={{background:"none",border:"1px solid #ddd",borderRadius:8,padding:"4px 12px",cursor:offset===0?"not-allowed":"pointer",fontSize:16,color:offset===0?"#ccc":"#444"}}>←</button>
          <div style={{textAlign:"center"}}>
            <div style={{fontSize:14,fontWeight:600,color:"#333"}}>{gunAdi}</div>
            <div style={{fontSize:12,color:"#888"}}>{formatDate(seciliGun)}</div>
          </div>
          <button onClick={()=>setOffset(o=>Math.min(6,o+1))} disabled={offset===6} style={{background:"none",border:"1px solid #ddd",borderRadius:8,padding:"4px 12px",cursor:offset===6?"not-allowed":"pointer",fontSize:16,color:offset===6?"#ccc":"#444"}}>→</button>
        </div>
        {gunBosluk.alex.length===0&&gunBosluk.soprano.length===0?(
          <div style={{fontSize:13,color:"#aaa",textAlign:"center",padding:12}}>Bu gün boşluk yok, tamamen dolu.</div>
        ):(
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {gunBosluk.alex.length>0&&(
              <div>
                <div style={{fontSize:12,color:"#2d6a35",fontWeight:600,marginBottom:4}}>🟢 Alex Lazer</div>
                <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                  {gunBosluk.alex.map((b,i)=>(
                    <span key={i} onClick={()=>onYeniRandevu("alex",b.saat,seciliGun)} style={{background:"#f0fdf4",border:"1px solid #86efac",borderRadius:20,padding:"3px 10px",fontSize:12,color:"#166534",cursor:"pointer"}}>
                      {b.saat} · {b.dk}dk +
                    </span>
                  ))}
                </div>
              </div>
            )}
            {gunBosluk.soprano.length>0&&(
              <div>
                <div style={{fontSize:12,color:"#5b3fa0",fontWeight:600,marginBottom:4}}>🟣 Soprano / Cilt</div>
                <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                  {gunBosluk.soprano.map((b,i)=>(
                    <span key={i} onClick={()=>onYeniRandevu("soprano",b.saat,seciliGun)} style={{background:"#f5f3ff",border:"1px solid #c4b5fd",borderRadius:20,padding:"3px 10px",fontSize:12,color:"#5b21b6",cursor:"pointer"}}>
                      {b.saat} · {b.dk}dk +
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bekleyenler */}
      <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.25rem",marginBottom:16}}>
        <div style={{fontSize:13,fontWeight:600,color:"#666",marginBottom:10}}>⏳ Bekleyenler — Uygun Boşlukla Eşleştirme</div>
        {bekleyenler.length===0?(
          <div style={{fontSize:13,color:"#aaa"}}>Bekleme listesi boş.</div>
        ):(
          (()=>{
            const kullanilanSlotlar=[];
            return bekleyenler.map(b=>{
              const tercihTarih=b.tercihTarih||b.tercih_tarih||"";
              const tercihSaat=b.tercihSaat||b.tercih_saat||"";
              // Tercih kriterlerine göre sırala: önce tercih tarih+saate uyan, sonra en yakın
              const uygunSlotlar=tumBosluklar7.filter(s=>
                s.oda===b.oda&&
                !kullanilanSlotlar.some(k=>k.tarih===s.tarih&&k.saat===s.saat&&k.oda===s.oda)
              );
              // Tercih varsa ona göre sırala
              if(tercihTarih||tercihSaat){
                uygunSlotlar.sort((a,b)=>{
                  const aScore=(tercihTarih&&a.tarih===tercihTarih?0:1)*100+
                    (tercihSaat?Math.abs(timeToMin(a.saat)-timeToMin(tercihSaat||"09:00")):0);
                  const bScore=(tercihTarih&&b.tarih===tercihTarih?0:1)*100+
                    (tercihSaat?Math.abs(timeToMin(b.saat)-timeToMin(tercihSaat||"09:00")):0);
                  return aScore-bScore;
                });
              }
              const uygunSlot=uygunSlotlar[0]||null;
              if(uygunSlot) kullanilanSlotlar.push(uygunSlot);
              return(
                <div key={b.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 12px",background:"#f7f7f5",borderRadius:8,marginBottom:6,gap:8}}>
                  <div>
                    <span style={{fontWeight:500,fontSize:14}}>{b.ad}</span>
                    <span style={{fontSize:12,color:"#888",marginLeft:8}}>{b.oda==="alex"?"🟢 Alex":"🟣 Soprano"}</span>
                  </div>
                  {uygunSlot?(
                    <button onClick={()=>{setSeciliTarih(uygunSlot.tarih);setAktifSekme("takvim");}} style={{...btnPrimary,fontSize:12,padding:"5px 12px",whiteSpace:"nowrap"}}>
                      {uygunSlot.tarih===bugun?"Bugün":uygunSlot.tarih===addDays(bugun,1)?"Yarın":uygunSlot.tarih} {uygunSlot.saat} →
                    </button>
                  ):(
                    <span style={{fontSize:12,color:"#aaa"}}>Uygun slot yok</span>
                  )}
                </div>
              );
            });
          })()
        )}
      </div>

      {/* Haftalık Doluluk */}
      <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.25rem"}}>
        <div style={{fontSize:13,fontWeight:600,color:"#666",marginBottom:14}}>📊 Haftalık Doluluk</div>
        <div style={{display:"flex",alignItems:"flex-end",gap:8,height:80}}>
          {haftaDoluluk.map((g,i)=>(
            <div key={i} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:4,cursor:"pointer"}} onClick={()=>setOffset(i)}>
              <div style={{fontSize:10,color:"#888"}}>%{g.yuzde}</div>
              <div style={{width:"100%",height:Math.max(g.yuzde*0.6,4),background:i===offset?"#f59e0b":g.yuzde>=80?"#16a34a":g.yuzde>=50?"#6366f1":"#d1d5db",borderRadius:4,border:i===offset?"2px solid #d97706":"none"}}/>
              <div style={{fontSize:10,color:i===offset?"#d97706":"#999",fontWeight:i===offset?600:400}}>{i===0?"Bug.":i===1?"Yar.":formatDate(g.tarih).slice(0,5)}</div>
            </div>
          ))}
        </div>
        <div style={{fontSize:11,color:"#aaa",marginTop:8,textAlign:"center"}}>Grafikteki güne tıklayınca o günün boşluklarını görebilirsin</div>
      </div>
    </div>
  );
}


// ── GELMEYENLERs ─────────────────────────────────────────────────────────────

// ── ANKET SONUÇLARI ──────────────────────────────────────────────────────────
function AnketSonucSekme({aktifRol}){
  const [anketler,setAnketler]=useState([]);
  const [gunlukRandevular,setGunlukRandevular]=useState([]);
  const [istatistikYukleniyor,setIstatistikYukleniyor]=useState(true);
  const [yukleniyor,setYukleniyor]=useState(true);
  const [filtre,setFiltre]=useState("hepsi");
  const [anketSekme,setAnketSekme]=useState("puanlar");
  const GOOGLE_LINK="https://g.page/r/CaLNk0c8C9CmEBM/review";
  const LAZER_SORULAR_METIN={s1:"Randevu ve karşılama sürecinden memnun kaldınız mı?",s2:"Personelimizin ilgi ve iletişimini nasıl değerlendirirsiniz?",s3:"İşlem sırasında kendinizi rahat ve güvende hissettiniz mi?",s4:"Mahremiyetinize yeterince özen gösterildiğini düşünüyor musunuz?",s5:"Klinik hijyenini nasıl değerlendirirsiniz?",s6:"İşlem öncesinde yeterince bilgilendirildiniz mi?",s7:"Genel memnuniyet puanı (1-10)",s8:"Tekrar aynı personelden hizmet almak ister misiniz?",s9:"Kliniğimizi yakınlarınıza tavsiye eder misiniz?",s10:"Görüş veya önerileriniz"};
  const CILT_SORULAR_METIN={s1:"İşlem öncesinde size yeterli bilgilendirme yapıldı mı?",s2:"Personelimizin ilgisini ve iletişimini nasıl değerlendirirsiniz?",s3:"İşlem sırasında kendinizi rahat hissettiniz mi?",s4:"Klinik hijyenini nasıl değerlendirirsiniz?",s5:"İşlem sonrasında öneriler ve bakım tavsiyeleri yeterince anlatıldı mı?",s6:"Genel memnuniyet puanı (1-10)",s7:"Aynı personelden tekrar hizmet almak ister misiniz?",s8:"Kliniğimizi yakınlarınıza tavsiye eder misiniz?",s9:"Görüş, öneri veya paylaşmak istediğiniz başka bir konu"};
  function soruMetni(anketTipi,key){const m=anketTipi==="lazer"?LAZER_SORULAR_METIN:CILT_SORULAR_METIN;return m[key]||key;}

  // Soru tipleri/seçenekleri (anket.html'deki LAZER_SORULAR/CILT_SORULAR ile birebir aynı olmalı — biri değişirse diğeri de güncellenmeli)
  const LAZER_SORULAR_TAM=[
    {id:"s1",tip:"yildiz"},{id:"s2",tip:"yildiz"},{id:"s3",tip:"yildiz"},
    {id:"s4",tip:"radio",secenekler:["Evet","Kısmen","Hayır"]},
    {id:"s5",tip:"yildiz"},{id:"s6",tip:"yildiz"},{id:"s7",tip:"puan"},
    {id:"s8",tip:"radio",secenekler:["Kesinlikle evet","Evet","Kararsızım","Hayır"]},
    {id:"s9",tip:"radio",secenekler:["Kesinlikle evet","Muhtemelen evet","Emin değilim","Hayır"]},
    {id:"s10",tip:"metin"},
  ];
  const CILT_SORULAR_TAM=[
    {id:"s1",tip:"yildiz"},{id:"s2",tip:"yildiz"},{id:"s3",tip:"yildiz"},{id:"s4",tip:"yildiz"},{id:"s5",tip:"yildiz"},
    {id:"s6",tip:"puan"},
    {id:"s7",tip:"radio",secenekler:["Kesinlikle evet","Evet","Kararsızım","Hayır"]},
    {id:"s8",tip:"radio",secenekler:["Kesinlikle evet","Muhtemelen evet","Emin değilim","Hayır"]},
    {id:"s9",tip:"metin"},
  ];
  function dagilimHesapla(sorular,grup){
    if(grup.length===0)return[];
    return sorular.filter(s=>s.tip==="yildiz"||s.tip==="radio").map(s=>{
      const secenekler=s.tip==="yildiz"?["5","4","3","2","1"]:s.secenekler;
      const sayaclar={};
      secenekler.forEach(sec=>sayaclar[sec]=0);
      let cevaplanan=0;
      grup.forEach(a=>{
        const cevap=a.cevaplar?.[s.id];
        if(cevap===undefined||cevap===null||cevap==="")return;
        const key=s.tip==="yildiz"?String(cevap):cevap;
        if(sayaclar[key]!==undefined){sayaclar[key]++;cevaplanan++;}
      });
      return{id:s.id,dagilim:secenekler.map(sec=>({secenek:s.tip==="yildiz"?`${sec}★`:sec,yuzde:cevaplanan>0?Math.round((sayaclar[sec]/cevaplanan)*100):0}))};
    });
  }
  function soruIstatistikleri(anketTipi){
    const sorular=anketTipi==="lazer"?LAZER_SORULAR_TAM:CILT_SORULAR_TAM;
    const grupTum=anketler.filter(a=>a.anket_tipi===anketTipi&&a.puan!=null&&a.puan<10);
    const grupAlex=grupTum.filter(a=>a.oda==="alex");
    const grupSoprano=grupTum.filter(a=>a.oda==="soprano");
    // Personel bazlı gruplar
    const personelGruplari={};
    ["Gülşah","Vesile","Hanife"].forEach(p=>{
      personelGruplari[p]=grupTum.filter(a=>{
        if(p==="Hanife")return a.oda==="soprano";
        const saat=randevuSaatMap.get(a.randevu_id);
        return a.oda==="alex"&&saat&&alexPersoneliTahmini(a.randevu_tarih,saat)===p;
      });
    });
    const alexDagilim=dagilimHesapla(sorular,grupAlex);
    const sopranoDagilim=dagilimHesapla(sorular,grupSoprano);
    const personelDagilimlari={};
    ["Gülşah","Vesile","Hanife"].forEach(p=>{personelDagilimlari[p]=dagilimHesapla(sorular,personelGruplari[p]);});
    const sonuc=alexDagilim.map((d,idx)=>{
      const sopD=sopranoDagilim[idx];
      const pDag={};
      ["Gülşah","Vesile","Hanife"].forEach(p=>{pDag[p]=personelDagilimlari[p]?.[idx];});
      return{
        id:d.id,
        metin:soruMetni(anketTipi,d.id),
        dagilim:d.dagilim.map((opt,i)=>({
          ...opt,
          alexYuzde:opt.yuzde,
          sopranoYuzde:sopD?.dagilim?.[i]?.yuzde,
          gulsahYuzde:pDag["Gülşah"]?.dagilim?.[i]?.yuzde,
          vesileYuzde:pDag["Vesile"]?.dagilim?.[i]?.yuzde,
          hanifeYuzde:pDag["Hanife"]?.dagilim?.[i]?.yuzde,
        }))
      };
    });
    return{grupSayisi:grupTum.length,alexSayisi:grupAlex.length,sopranoSayisi:grupSoprano.length,personelSayilari:Object.fromEntries(["Gülşah","Vesile","Hanife"].map(p=>[p,personelGruplari[p].length])),sonuc};
  }
  // Alex personel tahmini — ALEX_YENI_DUZEN'den itibaren Vesile/Gülşah, öncesi Hazal/Gülşah; ikisi de haftalık dönüşümlü
  function haftaBasiPazartesi(tarihStr){
    const d=new Date(tarihStr+"T00:00:00");
    const gun=d.getDay();
    const fark=gun===0?-6:1-gun;
    d.setDate(d.getDate()+fark);
    return d;
  }
  function alexPersoneliTahmini(tarih,saat){
    if(!tarih||!saat)return null;
    // Yeni düzen: Vesile/Gülşah haftalık dönüşümlü (sabah 09:00-14:00, öğleden sonra 14:30-19:30)
    if(tarih>=ALEX_YENI_DUZEN){const h=alexHaftaDuzeni(tarih);return timeToMin(saat)<14*60?h.sabah:h.ogle;}
    // Eski düzen (ALEX_YENI_DUZEN öncesi):
    // Referans: 2026-07-28 (Pazartesi) haftası Hazal sabahçı, Gülşah öğlenci. Her hafta değişir.
    const refHaftaBasi=new Date("2026-07-28T00:00:00");
    const oHaftaBasi=haftaBasiPazartesi(tarih);
    const haftaFarki=Math.round((oHaftaBasi-refHaftaBasi)/(7*86400000));
    const hazalSabahMi=(((haftaFarki%2)+2)%2)===0; // 0: referans haftayla aynı düzen (Hazal sabah)
    const sabahci=hazalSabahMi?"Hazal":"Gülşah";
    const oglenci=hazalSabahMi?"Gülşah":"Hazal";
    return timeToMin(saat)<14*60?sabahci:oglenci;
  }
  const randevuSaatMap=new Map(gunlukRandevular.map(r=>[r.id,r.saat]));
  const randevuTelMap=new Map(gunlukRandevular.filter(r=>r.tel).map(r=>[r.id,r.tel]));
  const lazerIstatistik=soruIstatistikleri("lazer");
  const ciltIstatistik=soruIstatistikleri("cilt");

  // "Aynı personelden tekrar hizmet almak ister misiniz?" — TÜM anketler üzerinden, oda bazlı (lazer=s8, cilt=s7, seçenekler aynı)
  function personelCevabi(a){return a.anket_tipi==="cilt"?a.cevaplar?.s7:a.cevaplar?.s8;}
  const PERSONEL_SECENEKLERI=["Kesinlikle evet","Evet","Kararsızım","Hayır"];
  function personelIstatistigi(odaAdi){
    const grup=anketler.filter(a=>a.oda===odaAdi&&personelCevabi(a));
    const sayaclar={};PERSONEL_SECENEKLERI.forEach(s=>sayaclar[s]=0);
    grup.forEach(a=>{const c=personelCevabi(a);if(sayaclar[c]!==undefined)sayaclar[c]++;});
    return{toplam:grup.length,dagilim:PERSONEL_SECENEKLERI.map(s=>({secenek:s,yuzde:grup.length>0?Math.round((sayaclar[s]/grup.length)*100):0}))};
  }
  function personelSecenekHastalari(odaAdi,secenek){
    const grup=anketler.filter(a=>a.oda===odaAdi&&personelCevabi(a)===secenek);
    return grup.map(a=>{
      const randevuSaati=randevuSaatMap.get(a.randevu_id);
      const personelTahmini=a.oda==="alex"&&randevuSaati?alexPersoneliTahmini(a.randevu_tarih,randevuSaati):null;
      return{hasta:a.hasta,puan:a.puan,tarih:a.tamamlama_tarih,oda:a.oda,randevuTarih:a.randevu_tarih,personel:personelTahmini};
    });
  }

  const alexPersonelIst=personelIstatistigi("alex");
  const sopranoPersonelIst=personelIstatistigi("soprano");

  // Personel bazlı "aynı personelden tekrar hizmet" istatistikleri — Gülşah/Hazal (Alex, saate göre tahmin), Hanife (Soprano, tümü)
  function personelBazliIstatistik(personelAdi,odaAdi){
    const grup=anketler.filter(a=>{
      if(!personelCevabi(a))return false;
      if(odaAdi==="soprano")return a.oda==="soprano";
      if(odaAdi==="alex"){
        const saat=randevuSaatMap.get(a.randevu_id);
        return a.oda==="alex"&&saat&&alexPersoneliTahmini(a.randevu_tarih,saat)===personelAdi;
      }
      return false;
    });
    const sayaclar={};PERSONEL_SECENEKLERI.forEach(s=>sayaclar[s]=0);
    grup.forEach(a=>{const c=personelCevabi(a);if(sayaclar[c]!==undefined)sayaclar[c]++;});
    return{toplam:grup.length,dagilim:PERSONEL_SECENEKLERI.map(s=>({secenek:s,yuzde:grup.length>0?Math.round((sayaclar[s]/grup.length)*100):0}))};
  }
  function personelBazliHastalar(personelAdi,odaAdi,secenek){
    return anketler.filter(a=>{
      if(personelCevabi(a)!==secenek)return false;
      if(odaAdi==="soprano")return a.oda==="soprano";
      if(odaAdi==="alex"){
        const saat=randevuSaatMap.get(a.randevu_id);
        return a.oda==="alex"&&saat&&alexPersoneliTahmini(a.randevu_tarih,saat)===personelAdi;
      }
      return false;
    }).map(a=>({hasta:a.hasta,puan:a.puan,tarih:a.tamamlama_tarih,oda:a.oda,randevuTarih:a.randevu_tarih,personel:personelAdi}));
  }
  const gulsahIst=personelBazliIstatistik("Gülşah","alex");
  const vesileIst=personelBazliIstatistik("Vesile","alex");
  const hanifeIst=personelBazliIstatistik("Hanife","soprano");

  useEffect(()=>{
    async function yukle(){
      try{
        const r=await sbGet("anketler","tamamlandi=eq.true&order=tamamlama_tarih.desc,id.desc");
        setAnketler(r);
      }catch(e){}
      setYukleniyor(false);
    }
    yukle();
    async function yukleRandevu(){
      try{
        const r=await sbGet("randevular","select=id,hasta,tarih,saat,anket_durum,tel");
        setGunlukRandevular(r);
      }catch(e){}
      setIstatistikYukleniyor(false);
    }
    yukleRandevu();
  },[]);

  // Güne göre grupla: toplam hasta (tekil isim) ve anket gönderilen hasta sayısı
  const gunlukIstatistik=(()=>{
    const map=new Map();
    gunlukRandevular.forEach(r=>{
      if(!r.tarih)return;
      if(!map.has(r.tarih))map.set(r.tarih,{tarih:r.tarih,hastalar:new Set(),gonderilen:new Set(),telsiz:new Set()});
      const g=map.get(r.tarih);
      g.hastalar.add(r.hasta);
      if(r.anket_durum==="gonderildi")g.gonderilen.add(r.hasta);
      if(!r.tel)g.telsiz.add(r.hasta);
    });
    return [...map.values()]
      .map(g=>({tarih:g.tarih,toplam:g.hastalar.size,gonderilen:g.gonderilen.size,telsiz:g.telsiz.size}))
      .filter(g=>g.tarih<=today())
      .sort((a,b)=>b.tarih.localeCompare(a.tarih))
      .slice(0,20);
  })();

  const sirali=[...anketler].sort((a,b)=>(b.tamamlama_tarih||"").localeCompare(a.tamamlama_tarih||""));
  const yuksekPuan=sirali.filter(a=>a.puan>=9);
  const dusukPuan=sirali.filter(a=>a.puan<=8&&a.puan>0);
  const cokDusukPuan=sirali.filter(a=>a.puan!=null&&a.puan<=5&&a.puan>0);
  const [cokDusukAcik,setCokDusukAcik]=useState(false);
  const [soruDetay,setSoruDetay]=useState(null); // {soruId, secenek, anketTipi, hastalar:[]}

  function soruSecenekHastalari(anketTipi,soruId,secenek,odaFiltre){
    const sorular=anketTipi==="lazer"?LAZER_SORULAR_TAM:CILT_SORULAR_TAM;
    const soru=sorular.find(s=>s.id===soruId);
    if(!soru)return[];
    const grup=anketler.filter(a=>a.anket_tipi===anketTipi&&a.puan!=null&&a.puan<10&&(!odaFiltre||a.oda===odaFiltre));
    return grup.filter(a=>{
      const cevap=a.cevaplar?.[soruId];
      if(cevap===undefined||cevap===null)return false;
      if(soru.tip==="yildiz"){
        if(secenek==="3_ve_alti")return Number(cevap)<=3;
        return String(cevap)===secenek;
      }
      return cevap===secenek;
    }).map(a=>({hasta:a.hasta,puan:a.puan,tarih:a.tamamlama_tarih,oda:a.oda,randevuTarih:a.randevu_tarih}));
  }

  function olumsuzMu(soru,secenek){
    if(soru.tip==="yildiz")return Number(secenek)<=3;
    if(soru.tip==="radio"){
      const olumsuzSecenekler=["Hayır","Kararsızım","Emin değilim","Kısmen"];
      return olumsuzSecenekler.includes(secenek);
    }
    return false;
  }
  const [anketArama,setAnketArama]=useState("");
  const gosterilenFiltreli=(()=>{
    let liste;
    if(filtre==="9ustu")liste=yuksekPuan;
    else if(filtre==="8alti")liste=sirali.filter(a=>a.puan>0&&a.puan<8);
    else if(filtre==="5alti")liste=cokDusukPuan;
    else liste=sirali.filter(a=>a.puan>0);
    if(anketArama.trim().length>=2){
      const arama=anketArama.toLowerCase().trim();
      liste=sirali.filter(a=>a.puan>0&&a.hasta?.toLowerCase().includes(arama));
    }
    return liste;
  })();
  const gosterilen=gosterilenFiltreli;
  const sekreterModu=aktifRol==="sekreter";
  const yoneticiMi=aktifRol==="yonetici";
  const ortalama=anketler.length>0?(anketler.reduce((s,a)=>s+(a.puan||0),0)/anketler.length).toFixed(1):"-";
  const onPuanlar=sirali.filter(a=>a.puan===10);
  const dokuzOnayli=sirali.filter(a=>a.puan===9&&a.google_link_onayli);
  const personelGoogleListesi=[...onPuanlar,...dokuzOnayli].sort((a,b)=>(b.tamamlama_tarih||"").localeCompare(a.tamamlama_tarih||""));
  async function googleLinkOnayla(a){
    try{
      await sbUpdate("anketler",a.id,{google_link_onayli:true});
      setAnketler(prev=>prev.map(x=>x.id===a.id?{...x,google_link_onayli:true}:x));
    }catch(e){console.error("Google link onay hatası",e);}
  }

  // Hasta görüşleri listesi
  const yorumlar=anketler.filter(a=>{
    const metin=a.anket_tipi==="cilt"?a.cevaplar?.s9:a.cevaplar?.s10;
    const ekYorum=a.ek_geri_bildirim;
    return(metin&&metin.trim())||(ekYorum&&ekYorum.trim());
  }).sort((a,b)=>(b.tamamlama_tarih||"").localeCompare(a.tamamlama_tarih||""));

  async function googleGonder(a){
    const ad=(a.hasta||"").split(" ")[0];
    const hitap=a.cinsiyet==="Bay"?"Merhabalar "+ad+" Bey,":a.cinsiyet==="Bayan"?"Merhabalar "+ad+" Hanım,":"Merhaba Sayın "+(a.hasta||"değerli hastamız")+",";
    const msg=hitap+"\nKliniğimize verdiğiniz destek için teşekkür ederiz. Google'da yorum bırakarak diğer hastalarımıza da yardımcı olabilir ve bize destek verebilirsiniz.\nGoogle Yorum Butonu:\n"+GOOGLE_LINK;
    let tel=randevuTelMap.get(a.randevu_id)||"";
    const ntel=telefonNormalize(tel);
    window.open("https://wa.me/"+(ntel?"90"+ntel:"")+"?text="+encodeURIComponent(msg),"_blank");
    try{
      await sbUpdate("anketler",a.id,{google_link_gonderildi:true});
      setAnketler(prev=>prev.map(x=>x.id===a.id?{...x,google_link_gonderildi:true}:x));
    }catch(e){console.error("Google link güncelleme hatası",e);}
  }

  if(yukleniyor) return <div style={{padding:40,textAlign:"center",color:"#aaa"}}>Yükleniyor...</div>;

  /* ─── YÖNETİCİ DIŞI ROLLER: sadece 10/10 anketler + Google link ─── */
  if(!yoneticiMi){
    return(
      <div>
        <h2 style={{fontSize:18,fontWeight:600,marginBottom:12}}>📊 Anket Sonuçları — Google Yorum Gönder</h2>
        <div style={{background:"#f0fdf4",border:"1px solid #86efac",borderRadius:12,padding:"14px 16px",marginBottom:16}}>
          <span style={{fontSize:14,color:"#16a34a",fontWeight:600}}>⭐ Google Yorum Gönderilebilecek Hastalar: {personelGoogleListesi.length}</span>
        </div>
        {personelGoogleListesi.length===0?(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"3rem",textAlign:"center",color:"#aaa"}}>Henüz Google yorum gönderilecek hasta yok.</div>
        ):(
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {personelGoogleListesi.map(a=>(
              <div key={a.id} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"12px 16px"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <div>
                    <span style={{fontWeight:600,fontSize:14}}>{a.hasta}</span>
                    <span style={{marginLeft:10,fontSize:22,fontWeight:700,color:"#16a34a"}}>10/10</span>
                  </div>
                  <div style={{display:"flex",alignItems:"center",gap:8}}>
                    {(()=>{
                      const suresi=a.tamamlama_tarih&&a.tamamlama_tarih<addDays(today(),-7);
                      if(a.google_link_gonderildi) return <span style={{fontSize:12,color:"#f59e0b",fontWeight:600}}>Link yollandı.</span>;
                      if(suresi) return <span style={{fontSize:12,color:"#dc2626",fontWeight:600}}>Link süresi geçtiği için inaktif oldu</span>;
                      return <button onClick={()=>googleGonder(a)} style={{...btnPrimary,fontSize:12,padding:"6px 14px",background:"#16a34a",display:"flex",alignItems:"center",gap:4}}>⭐ Google Linki Gönder</button>;
                    })()}
                    <span style={{fontSize:11,color:"#888"}}>{a.tamamlama_tarih}</span>
                  </div>
                </div>
                <div style={{fontSize:12,color:"#888"}}>{a.anket_tipi==="lazer"?(a.oda==="alex"?"Alex Lazer":a.oda==="soprano"?"Soprano Lazer":"Lazer Epilasyon"):"Cilt/Karbon/Tüy"}{a.randevu_tarih&&<span style={{marginLeft:6,color:"#6366f1"}}>| Randevu: {a.randevu_tarih}</span>}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:12}}>📊 Anket Sonuçları</h2>

      {/* Üst sekmeler */}
      <div style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap"}}>
        {[
          {id:"puanlar",label:"📊 Puanlamalar",sayi:anketler.length},
          {id:"gorusler",label:"💬 Hasta Görüşleri",sayi:yorumlar.length},
          {id:"istatistikler",label:"📈 İstatistikler"},
        ].map(s=>(
          <button key={s.id} onClick={()=>setAnketSekme(s.id)} style={{padding:"10px 18px",borderRadius:10,border:anketSekme===s.id?"2px solid #6366f1":"1px solid #ddd",background:anketSekme===s.id?"#eef0ff":"#fff",color:anketSekme===s.id?"#6366f1":"#555",fontWeight:anketSekme===s.id?700:400,fontSize:14,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:6}}>
            {s.label}{s.sayi!==undefined&&<span style={{background:anketSekme===s.id?"#6366f1":"#e8e6e0",color:anketSekme===s.id?"#fff":"#888",fontSize:11,fontWeight:700,padding:"1px 7px",borderRadius:20}}>{s.sayi}</span>}
          </button>
        ))}
      </div>

      {/* ═══ PUANLAMALAR SEKMESİ ═══ */}
      {anketSekme==="puanlar"&&(<>
        <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:12,marginBottom:20}}>
          {[
            {l:"Toplam Anket",v:anketler.length,c:"#6366f1"},
            {l:"Ortalama Puan",v:ortalama,c:"#16a34a"},
            {l:"8+ Puan (Mutlu)",v:yuksekPuan.length,c:"#f59e0b"},
            {l:"5 ve altı ⚠️",v:cokDusukPuan.length,c:"#dc2626",tikla:true},
          ].map(s=>(
            <div key={s.l} onClick={s.tikla?()=>setCokDusukAcik(v=>!v):undefined} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"14px 16px",cursor:s.tikla?"pointer":undefined}}>
              <div style={{fontSize:11,color:"#888"}}>{s.l}</div>
              <div style={{fontSize:24,fontWeight:700,color:s.c}}>{s.v}</div>
            </div>
          ))}
        </div>

        {cokDusukAcik&&cokDusukPuan.length>0&&(
          <div style={{background:"#fff",border:"1px solid #fca5a5",borderRadius:12,marginBottom:20,overflow:"hidden"}}>
            <div style={{padding:"12px 16px",background:"#fef2f2",borderBottom:"1px solid #fca5a5"}}>
              <span style={{fontWeight:600,fontSize:14,color:"#dc2626"}}>⚠️ 5 ve Altı Puan Veren Hastalar ({cokDusukPuan.length})</span>
            </div>
            <div style={{maxHeight:350,overflowY:"auto"}}>
              {cokDusukPuan.map((a,i)=>{
                const randevuSaati=randevuSaatMap.get(a.randevu_id);
                const personelTahmini=a.oda==="alex"&&randevuSaati?alexPersoneliTahmini(a.randevu_tarih,randevuSaati):null;
                return(
                  <div key={a.id||i} style={{padding:"10px 16px",borderBottom:i<cokDusukPuan.length-1?"1px solid #f5f5f2":"none"}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                      <div><span style={{fontWeight:600,fontSize:13}}>{a.hasta}</span><span style={{marginLeft:8,fontSize:20,fontWeight:700,color:"#dc2626"}}>{a.puan}/10</span></div>
                      <span style={{fontSize:11,color:"#888"}}>{a.tamamlama_tarih}</span>
                    </div>
                    <div style={{fontSize:12,color:"#888",marginTop:2}}>{a.oda==="alex"?"Alex Lazer":a.oda==="soprano"?"Soprano":"—"}{a.randevu_tarih&&<span> · Randevu: {a.randevu_tarih}</span>}{personelTahmini&&<span style={{color:"#7c3aed",fontWeight:600}}> · 👤 {personelTahmini} (tahmini)</span>}</div>
                    {a.cevaplar&&Object.entries(a.cevaplar).filter(([k,v])=>k.startsWith("s")&&v).map(([k,v])=>(<div key={k} style={{fontSize:11,color:"#666",marginTop:2}}><span style={{color:"#aaa"}}>{soruMetni(a.anket_tipi,k)}:</span> <strong>{v}</strong></div>))}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {!sekreterModu&&<div style={{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap",alignItems:"center"}}>
          <button onClick={()=>{setFiltre("hepsi");setAnketArama("");}} style={{...chipStyle(filtre==="hepsi"&&!anketArama),fontSize:13}}>Tümü ({sirali.filter(a=>a.puan>0).length})</button>
          <button onClick={()=>{setFiltre("9ustu");setAnketArama("");}} style={{...chipStyle(filtre==="9ustu"&&!anketArama),fontSize:13,background:filtre==="9ustu"&&!anketArama?"#f0fdf4":undefined,color:filtre==="9ustu"&&!anketArama?"#16a34a":undefined,border:filtre==="9ustu"&&!anketArama?"1.5px solid #86efac":undefined}}>⭐ 9 üstü ({yuksekPuan.length})</button>
          <button onClick={()=>{setFiltre("8alti");setAnketArama("");}} style={{...chipStyle(filtre==="8alti"&&!anketArama),fontSize:13,background:filtre==="8alti"&&!anketArama?"#fff7ed":undefined,color:filtre==="8alti"&&!anketArama?"#c2410c":undefined,border:filtre==="8alti"&&!anketArama?"1.5px solid #fed7aa":undefined}}>📋 8 altı ({sirali.filter(a=>a.puan>0&&a.puan<8).length})</button>
          <button onClick={()=>{setFiltre("5alti");setAnketArama("");}} style={{...chipStyle(filtre==="5alti"&&!anketArama),fontSize:13,background:filtre==="5alti"&&!anketArama?"#fef2f2":undefined,color:filtre==="5alti"&&!anketArama?"#dc2626":undefined,border:filtre==="5alti"&&!anketArama?"1.5px solid #fca5a5":undefined}}>⚠️ 5 altı ({cokDusukPuan.length})</button>
          <input value={anketArama} onChange={e=>setAnketArama(e.target.value)} placeholder="🔍 Hasta adıyla ara..." style={{...inputStyle,width:180,fontSize:13,padding:"7px 12px"}}/>
          {anketArama&&<span style={{fontSize:12,color:"#6366f1",fontWeight:600}}>{gosterilen.length} sonuç</span>}
        </div>}

        {gosterilen.length>0&&(
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {gosterilen.slice(0,50).map(a=>{
              const randevuSaati=randevuSaatMap.get(a.randevu_id);
              const personel=a.oda==="alex"&&randevuSaati?alexPersoneliTahmini(a.randevu_tarih,randevuSaati):a.oda==="soprano"?"Hanife":null;
              return(
              <div key={a.id} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"12px 16px"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <div><span style={{fontWeight:600,fontSize:14}}>{a.hasta}</span><span style={{marginLeft:10,fontSize:22,fontWeight:700,color:a.puan>=9?"#16a34a":a.puan>=7?"#f59e0b":"#dc2626"}}>{a.puan}/10</span></div>
                  <div style={{display:"flex",alignItems:"center",gap:8}}>
                    {(()=>{const suresi=a.tamamlama_tarih&&a.tamamlama_tarih<addDays(today(),-7);
                      if(a.puan===10){if(a.google_link_gonderildi)return <span style={{fontSize:11,color:"#f59e0b",fontWeight:600}}>Link yollandı.</span>;if(suresi)return <span style={{fontSize:11,color:"#dc2626",fontWeight:600}}>Link süresi geçti</span>;return <button onClick={()=>googleGonder(a)} style={{...btnPrimary,fontSize:11,padding:"4px 10px",background:"#16a34a"}}>⭐ Google Yorum</button>;}
                      if(a.puan===9){if(a.google_link_gonderildi)return <span style={{fontSize:11,color:"#f59e0b",fontWeight:600}}>Link yollandı.</span>;if(suresi)return <span style={{fontSize:11,color:"#dc2626",fontWeight:600}}>Link süresi geçti</span>;if(a.google_link_onayli)return <button onClick={()=>googleGonder(a)} style={{...btnPrimary,fontSize:11,padding:"4px 10px",background:"#16a34a"}}>⭐ Google Yorum</button>;return <button onClick={()=>googleLinkOnayla(a)} style={{...btnPrimary,fontSize:11,padding:"4px 10px",background:"#f59e0b"}}>📋 Link Butonu Oluştur</button>;}
                      return null;})()}
                    <span style={{fontSize:11,color:"#888"}}>{a.tamamlama_tarih}</span>
                  </div>
                </div>
                <div style={{fontSize:12,color:"#888"}}>{a.anket_tipi==="lazer"?(a.oda==="alex"?"Alex Lazer":a.oda==="soprano"?"Soprano Lazer":"Lazer Epilasyon"):"Cilt/Karbon/Tüy"}{a.randevu_tarih&&<span style={{marginLeft:6,color:"#6366f1"}}>| Randevu: {a.randevu_tarih}</span>}{personel&&<span style={{marginLeft:6,color:"#7c3aed",fontWeight:600}}>| 👤 {personel}</span>}</div>
                {a.cevaplar&&aktifRol!=="sekreter"&&(
                  <details style={{marginTop:6}}>
                    <summary style={{cursor:"pointer",fontSize:12,color:"#6366f1"}}>Cevapları göster</summary>
                    <div style={{marginTop:6,padding:"8px 10px",background:"#f7f7f5",borderRadius:8}}>
                      {Object.entries(a.cevaplar).map(([k,v])=>(<div key={k} style={{marginBottom:4}}><strong style={{color:"#555"}}>{soruMetni(a.anket_tipi,k)}</strong><br/><span style={{color:"#333"}}>{String(v)}</span></div>))}
                    </div>
                  </details>
                )}
              </div>);
            })}
          </div>
        )}
      </>)}

      {/* ═══ HASTA GÖRÜŞLERİ SEKMESİ ═══ */}
      {anketSekme==="gorusler"&&(
        <div>
          {yorumlar.length===0?(
            <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"3rem",textAlign:"center",color:"#aaa"}}>Henüz görüş yazan hasta yok.</div>
          ):(
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              {yorumlar.map((a,i)=>{
                const metin=a.anket_tipi==="cilt"?a.cevaplar?.s9:a.cevaplar?.s10;
                const ekYorum=a.ek_geri_bildirim;
                const randevuSaati=randevuSaatMap.get(a.randevu_id);
                const personel=a.oda==="alex"&&randevuSaati?alexPersoneliTahmini(a.randevu_tarih,randevuSaati):a.oda==="soprano"?"Hanife":null;
                return(
                  <div key={a.id||i} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"12px 16px"}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
                      <span style={{fontWeight:600,fontSize:13}}>{a.hasta} <span style={{fontWeight:400,color:a.puan<=5?"#dc2626":a.puan<=8?"#f59e0b":"#16a34a",fontSize:12}}>{a.puan}/10</span></span>
                      <span style={{fontSize:11,color:"#888"}}>{a.tamamlama_tarih} · {a.oda==="alex"?"Alex":"Soprano"}{personel&&<span style={{color:"#7c3aed"}}> · {personel}</span>}</span>
                    </div>
                    {metin&&metin.trim()&&<div style={{fontSize:13,color:"#555",background:"#f7f7f5",padding:"10px 12px",borderRadius:8,marginBottom:ekYorum?6:0,lineHeight:1.5}}>"{metin.trim()}"</div>}
                    {ekYorum&&ekYorum.trim()&&<div style={{fontSize:13,color:"#dc2626",background:"#fef2f2",padding:"10px 12px",borderRadius:8,lineHeight:1.5}}>📝 Ek görüş: "{ekYorum.trim()}"</div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ═══ İSTATİSTİKLER SEKMESİ ═══ */}
      {anketSekme==="istatistikler"&&(<>

      {cokDusukAcik&&cokDusukPuan.length>0&&(
        <div style={{background:"#fff",border:"1px solid #fca5a5",borderRadius:12,marginBottom:20,overflow:"hidden"}}>
          <div style={{padding:"12px 16px",background:"#fef2f2",borderBottom:"1px solid #fca5a5"}}>
            <span style={{fontWeight:600,fontSize:14,color:"#dc2626"}}>⚠️ 5 ve Altı Puan Veren Hastalar ({cokDusukPuan.length})</span>
          </div>
          <div style={{maxHeight:350,overflowY:"auto"}}>
            {cokDusukPuan.map((a,i)=>{
              const randevuSaati=randevuSaatMap.get(a.randevu_id);
              const personelTahmini=a.oda==="alex"&&randevuSaati?alexPersoneliTahmini(a.randevu_tarih,randevuSaati):null;
              return(
                <div key={a.id||i} style={{padding:"10px 16px",borderBottom:i<cokDusukPuan.length-1?"1px solid #f5f5f2":"none"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <div>
                      <span style={{fontWeight:600,fontSize:13}}>{a.hasta}</span>
                      <span style={{marginLeft:8,fontSize:20,fontWeight:700,color:"#dc2626"}}>{a.puan}/10</span>
                    </div>
                    <span style={{fontSize:11,color:"#888"}}>{a.tamamlama_tarih}</span>
                  </div>
                  <div style={{fontSize:12,color:"#888",marginTop:2}}>
                    {a.oda==="alex"?"Alex Lazer":a.oda==="soprano"?"Soprano":"—"}
                    {a.randevu_tarih&&<span> · Randevu: {a.randevu_tarih}</span>}
                    {personelTahmini&&<span style={{color:"#7c3aed",fontWeight:600}}> · 👤 {personelTahmini} (tahmini)</span>}
                  </div>
                  {a.cevaplar&&Object.entries(a.cevaplar).filter(([k,v])=>k.startsWith("s")&&v).map(([k,v])=>(
                    <div key={k} style={{fontSize:11,color:"#666",marginTop:2}}>
                      <span style={{color:"#aaa"}}>{soruMetni(a.anket_tipi,k)}:</span> <strong>{v}</strong>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(alexPersonelIst.toplam>0||sopranoPersonelIst.toplam>0)&&(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,marginBottom:20,overflow:"hidden"}}>
          <div style={{padding:"12px 16px",background:"#eef0ff",borderBottom:"1px solid #c7d2fe"}}>
            <span style={{fontWeight:600,fontSize:14,color:"#4338ca"}}>👤 Aynı Personelden Tekrar Hizmet Alma İsteği (tüm anketler)</span>
          </div>
          <div style={{padding:"14px 16px",display:"grid",gridTemplateColumns:alexPersonelIst.toplam>0&&sopranoPersonelIst.toplam>0?"1fr 1fr":"1fr",gap:20}}>
            {alexPersonelIst.toplam>0&&(
              <div>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:8}}>Alex Lazer ({alexPersonelIst.toplam} kişi)</div>
                {alexPersonelIst.dagilim.map(d=>{
                  const olumsuz=d.secenek==="Hayır"||d.secenek==="Kararsızım";
                  return(
                  <div key={d.secenek} onClick={()=>setSoruDetay({soruId:"personel_alex",secenek:d.secenek,anketTipi:"lazer",metin:"Tekrar aynı personelden hizmet almak ister misiniz? (Alex)",secenekLabel:d.secenek,hastalar:personelSecenekHastalari("alex",d.secenek)})} style={{display:"flex",alignItems:"center",gap:6,marginBottom:4,cursor:"pointer",background:olumsuz?"#fffbeb":"transparent",borderRadius:4,padding:"2px 0"}}>
                    <span style={{fontSize:12,color:olumsuz?"#dc2626":"#555",width:110,flexShrink:0,fontWeight:olumsuz?700:400}}>{d.secenek}{olumsuz&&" 👆"}</span>
                    <div style={{flex:1,background:"#f0f0ed",borderRadius:6,height:8,overflow:"hidden"}}>
                      <div style={{width:`${d.yuzde}%`,height:"100%",background:d.secenek==="Hayır"?"#dc2626":d.secenek==="Kararsızım"?"#f59e0b":"#22c55e"}}/>
                    </div>
                    <span style={{fontSize:12,fontWeight:700,color:"#555",width:34,textAlign:"right",flexShrink:0}}>%{d.yuzde}</span>
                  </div>);
                })}
                <div style={{fontSize:11,color:"#dc2626",fontWeight:700,marginTop:6}}>Hayır + Kararsızım toplam: %{(alexPersonelIst.dagilim.find(d=>d.secenek==="Hayır")?.yuzde||0)+(alexPersonelIst.dagilim.find(d=>d.secenek==="Kararsızım")?.yuzde||0)}</div>
              </div>
            )}
            {sopranoPersonelIst.toplam>0&&(
              <div>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:8}}>Soprano ({sopranoPersonelIst.toplam} kişi)</div>
                {sopranoPersonelIst.dagilim.map(d=>{
                  const olumsuz=d.secenek==="Hayır"||d.secenek==="Kararsızım";
                  return(
                  <div key={d.secenek} onClick={()=>setSoruDetay({soruId:"personel_soprano",secenek:d.secenek,anketTipi:"lazer",metin:"Tekrar aynı personelden hizmet almak ister misiniz? (Soprano)",secenekLabel:d.secenek,hastalar:personelSecenekHastalari("soprano",d.secenek)})} style={{display:"flex",alignItems:"center",gap:6,marginBottom:4,cursor:"pointer",background:olumsuz?"#fffbeb":"transparent",borderRadius:4,padding:"2px 0"}}>
                    <span style={{fontSize:12,color:olumsuz?"#dc2626":"#555",width:110,flexShrink:0,fontWeight:olumsuz?700:400}}>{d.secenek}{olumsuz&&" 👆"}</span>
                    <div style={{flex:1,background:"#f0f0ed",borderRadius:6,height:8,overflow:"hidden"}}>
                      <div style={{width:`${d.yuzde}%`,height:"100%",background:d.secenek==="Hayır"?"#dc2626":d.secenek==="Kararsızım"?"#f59e0b":"#22c55e"}}/>
                    </div>
                    <span style={{fontSize:12,fontWeight:700,color:"#555",width:34,textAlign:"right",flexShrink:0}}>%{d.yuzde}</span>
                  </div>);
                })}
                <div style={{fontSize:11,color:"#dc2626",fontWeight:700,marginTop:6}}>Hayır + Kararsızım toplam: %{(sopranoPersonelIst.dagilim.find(d=>d.secenek==="Hayır")?.yuzde||0)+(sopranoPersonelIst.dagilim.find(d=>d.secenek==="Kararsızım")?.yuzde||0)}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {(gulsahIst.toplam>0||vesileIst.toplam>0||hanifeIst.toplam>0)&&(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,marginBottom:20,overflow:"hidden"}}>
          <div style={{padding:"12px 16px",background:"#f0fdf4",borderBottom:"1px solid #bbf7d0"}}>
            <span style={{fontWeight:600,fontSize:14,color:"#16a34a"}}>👤 Personel Bazlı — Tekrar Hizmet Alma İsteği (tahmini)</span>
          </div>
          <div style={{padding:"14px 16px",display:"grid",gridTemplateColumns:[gulsahIst.toplam>0,vesileIst.toplam>0,hanifeIst.toplam>0].filter(Boolean).length>=2?"repeat(auto-fit,minmax(180px,1fr))":"1fr",gap:16}}>
            {gulsahIst.toplam>0&&(
              <div>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:8}}>Gülşah ({gulsahIst.toplam} kişi)</div>
                {gulsahIst.dagilim.map(d=>{
                  const olumsuz=d.secenek==="Hayır"||d.secenek==="Kararsızım";
                  return(
                  <div key={d.secenek} onClick={()=>setSoruDetay({soruId:"personel_gulsah",secenek:d.secenek,anketTipi:"lazer",metin:"Tekrar aynı personelden hizmet almak ister misiniz? (Gülşah — tahmini)",secenekLabel:d.secenek,hastalar:personelBazliHastalar("Gülşah","alex",d.secenek)})} style={{display:"flex",alignItems:"center",gap:6,marginBottom:4,cursor:"pointer",background:olumsuz?"#fffbeb":"transparent",borderRadius:4,padding:"2px 0"}}>
                    <span style={{fontSize:11,color:olumsuz?"#dc2626":"#555",width:90,flexShrink:0,fontWeight:olumsuz?700:400}}>{d.secenek}</span>
                    <div style={{flex:1,background:"#f0f0ed",borderRadius:6,height:7,overflow:"hidden"}}>
                      <div style={{width:`${d.yuzde}%`,height:"100%",background:olumsuz?"#dc2626":"#22c55e"}}/>
                    </div>
                    <span style={{fontSize:11,fontWeight:700,color:"#555",width:30,textAlign:"right",flexShrink:0}}>%{d.yuzde}</span>
                  </div>);
                })}
                <div style={{fontSize:10,color:"#dc2626",fontWeight:700,marginTop:4}}>Hayır+Kararsızım: %{(gulsahIst.dagilim.find(d=>d.secenek==="Hayır")?.yuzde||0)+(gulsahIst.dagilim.find(d=>d.secenek==="Kararsızım")?.yuzde||0)}</div>
              </div>
            )}
            {vesileIst.toplam>0&&(
              <div>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:8}}>Vesile ({vesileIst.toplam} kişi)</div>
                {vesileIst.dagilim.map(d=>{
                  const olumsuz=d.secenek==="Hayır"||d.secenek==="Kararsızım";
                  return(
                  <div key={d.secenek} onClick={()=>setSoruDetay({soruId:"personel_vesile",secenek:d.secenek,anketTipi:"lazer",metin:"Tekrar aynı personelden hizmet almak ister misiniz? (Vesile — tahmini)",secenekLabel:d.secenek,hastalar:personelBazliHastalar("Vesile","alex",d.secenek)})} style={{display:"flex",alignItems:"center",gap:6,marginBottom:4,cursor:"pointer",background:olumsuz?"#fffbeb":"transparent",borderRadius:4,padding:"2px 0"}}>
                    <span style={{fontSize:11,color:olumsuz?"#dc2626":"#555",width:90,flexShrink:0,fontWeight:olumsuz?700:400}}>{d.secenek}</span>
                    <div style={{flex:1,background:"#f0f0ed",borderRadius:6,height:7,overflow:"hidden"}}>
                      <div style={{width:`${d.yuzde}%`,height:"100%",background:olumsuz?"#dc2626":"#22c55e"}}/>
                    </div>
                    <span style={{fontSize:11,fontWeight:700,color:"#555",width:30,textAlign:"right",flexShrink:0}}>%{d.yuzde}</span>
                  </div>);
                })}
                <div style={{fontSize:10,color:"#dc2626",fontWeight:700,marginTop:4}}>Hayır+Kararsızım: %{(vesileIst.dagilim.find(d=>d.secenek==="Hayır")?.yuzde||0)+(vesileIst.dagilim.find(d=>d.secenek==="Kararsızım")?.yuzde||0)}</div>
              </div>
            )}
            {hanifeIst.toplam>0&&(
              <div>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:8}}>Hanife ({hanifeIst.toplam} kişi)</div>
                {hanifeIst.dagilim.map(d=>{
                  const olumsuz=d.secenek==="Hayır"||d.secenek==="Kararsızım";
                  return(
                  <div key={d.secenek} onClick={()=>setSoruDetay({soruId:"personel_hanife",secenek:d.secenek,anketTipi:"lazer",metin:"Tekrar aynı personelden hizmet almak ister misiniz? (Hanife)",secenekLabel:d.secenek,hastalar:personelBazliHastalar("Hanife","soprano",d.secenek)})} style={{display:"flex",alignItems:"center",gap:6,marginBottom:4,cursor:"pointer",background:olumsuz?"#fffbeb":"transparent",borderRadius:4,padding:"2px 0"}}>
                    <span style={{fontSize:11,color:olumsuz?"#dc2626":"#555",width:90,flexShrink:0,fontWeight:olumsuz?700:400}}>{d.secenek}</span>
                    <div style={{flex:1,background:"#f0f0ed",borderRadius:6,height:7,overflow:"hidden"}}>
                      <div style={{width:`${d.yuzde}%`,height:"100%",background:olumsuz?"#dc2626":"#22c55e"}}/>
                    </div>
                    <span style={{fontSize:11,fontWeight:700,color:"#555",width:30,textAlign:"right",flexShrink:0}}>%{d.yuzde}</span>
                  </div>);
                })}
                <div style={{fontSize:10,color:"#dc2626",fontWeight:700,marginTop:4}}>Hayır+Kararsızım: %{(hanifeIst.dagilim.find(d=>d.secenek==="Hayır")?.yuzde||0)+(hanifeIst.dagilim.find(d=>d.secenek==="Kararsızım")?.yuzde||0)}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {(lazerIstatistik.grupSayisi>0||ciltIstatistik.grupSayisi>0)&&(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,marginBottom:20,overflow:"hidden"}}>
          <div style={{padding:"12px 16px",background:"#fff7ed",borderBottom:"1px solid #fed7aa"}}>
            <span style={{fontWeight:600,fontSize:14,color:"#c2410c"}}>📉 Düşük Puan Analizi (10 altı puan verenler arasında)</span>
          </div>
          <div style={{padding:"14px 16px"}}>
            {lazerIstatistik.grupSayisi>0&&(
              <div style={{marginBottom:20}}>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:10}}>Lazer Epilasyon ({lazerIstatistik.grupSayisi} kişi — <span style={{color:"#2563eb"}}>Alex: {lazerIstatistik.alexSayisi}</span> · <span style={{color:"#7c3aed"}}>Soprano: {lazerIstatistik.sopranoSayisi}</span>)</div>
                {lazerIstatistik.sonuc.map(s=>{
                  const soru=LAZER_SORULAR_TAM.find(q=>q.id===s.id);
                  return(
                  <div key={s.id} style={{marginBottom:16}}>
                    <div style={{fontSize:12,color:"#666",marginBottom:6,fontWeight:600}}>{s.metin}</div>
                    <div style={{overflowX:"auto"}}>
                    <table style={{width:"100%",fontSize:11,borderCollapse:"collapse",minWidth:500}}>
                      <thead><tr style={{color:"#aaa",textAlign:"left"}}><th style={{fontWeight:400,width:100,paddingBottom:4}}>Seçenek</th><th style={{fontWeight:400,paddingBottom:4,color:"#2563eb"}}>Alex %</th><th style={{fontWeight:400,paddingBottom:4,color:"#7c3aed"}}>Soprano %</th><th style={{fontWeight:400,paddingBottom:4,color:"#059669"}}>Gülşah %</th><th style={{fontWeight:400,paddingBottom:4,color:"#d97706"}}>Vesile %</th><th style={{fontWeight:400,paddingBottom:4,color:"#dc2626"}}>Hanife %</th></tr></thead>
                      <tbody>{s.dagilim.map(d=>{
                        const olumsuz=soru&&olumsuzMu(soru,soru.tip==="yildiz"?d.secenek.replace("★",""):d.secenek);
                        return(
                        <tr key={d.secenek} onClick={olumsuz?()=>setSoruDetay({soruId:s.id,secenek:soru.tip==="yildiz"?"3_ve_alti":d.secenek,anketTipi:"lazer",metin:s.metin,secenekLabel:soru.tip==="yildiz"?"3★ ve altı":d.secenek,hastalar:soruSecenekHastalari("lazer",s.id,soru.tip==="yildiz"?"3_ve_alti":d.secenek,null)}):undefined} style={{cursor:olumsuz?"pointer":undefined,background:olumsuz?"#fffbeb":undefined}}>
                          <td style={{padding:"3px 0",color:olumsuz?"#dc2626":"#555",fontWeight:olumsuz?600:400}}>{d.secenek}{olumsuz&&" 👆"}</td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#eff6ff",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.alexYuzde??0}%`,height:"100%",background:"#2563eb"}}/></div><span style={{fontWeight:700,color:"#2563eb",minWidth:26}}>%{d.alexYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#f3f0ff",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.sopranoYuzde??0}%`,height:"100%",background:"#7c3aed"}}/></div><span style={{fontWeight:700,color:"#7c3aed",minWidth:26}}>%{d.sopranoYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#ecfdf5",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.gulsahYuzde??0}%`,height:"100%",background:"#059669"}}/></div><span style={{fontWeight:700,color:"#059669",minWidth:26}}>%{d.gulsahYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#fffbeb",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.vesileYuzde??0}%`,height:"100%",background:"#d97706"}}/></div><span style={{fontWeight:700,color:"#d97706",minWidth:26}}>%{d.vesileYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#fef2f2",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.hanifeYuzde??0}%`,height:"100%",background:"#dc2626"}}/></div><span style={{fontWeight:700,color:"#dc2626",minWidth:26}}>%{d.hanifeYuzde??0}</span></div></td>
                        </tr>);
                      })}</tbody>
                    </table>
                    </div>
                  </div>);
                })}
              </div>
            )}
            {ciltIstatistik.grupSayisi>0&&(
              <div>
                <div style={{fontSize:12,fontWeight:700,color:"#555",marginBottom:10}}>Cilt/Karbon/Tüy ({ciltIstatistik.grupSayisi} kişi — <span style={{color:"#2563eb"}}>Alex: {ciltIstatistik.alexSayisi}</span> · <span style={{color:"#7c3aed"}}>Soprano: {ciltIstatistik.sopranoSayisi}</span>)</div>
                {ciltIstatistik.sonuc.map(s=>{
                  const soru=CILT_SORULAR_TAM.find(q=>q.id===s.id);
                  return(
                  <div key={s.id} style={{marginBottom:16}}>
                    <div style={{fontSize:12,color:"#666",marginBottom:6,fontWeight:600}}>{s.metin}</div>
                    <div style={{overflowX:"auto"}}>
                    <table style={{width:"100%",fontSize:11,borderCollapse:"collapse",minWidth:500}}>
                      <thead><tr style={{color:"#aaa",textAlign:"left"}}><th style={{fontWeight:400,width:100,paddingBottom:4}}>Seçenek</th><th style={{fontWeight:400,paddingBottom:4,color:"#2563eb"}}>Alex %</th><th style={{fontWeight:400,paddingBottom:4,color:"#7c3aed"}}>Soprano %</th><th style={{fontWeight:400,paddingBottom:4,color:"#059669"}}>Gülşah %</th><th style={{fontWeight:400,paddingBottom:4,color:"#d97706"}}>Vesile %</th><th style={{fontWeight:400,paddingBottom:4,color:"#dc2626"}}>Hanife %</th></tr></thead>
                      <tbody>{s.dagilim.map(d=>{
                        const olumsuz=soru&&olumsuzMu(soru,soru.tip==="yildiz"?d.secenek.replace("★",""):d.secenek);
                        return(
                        <tr key={d.secenek} onClick={olumsuz?()=>setSoruDetay({soruId:s.id,secenek:soru.tip==="yildiz"?"3_ve_alti":d.secenek,anketTipi:"cilt",metin:s.metin,secenekLabel:soru.tip==="yildiz"?"3★ ve altı":d.secenek,hastalar:soruSecenekHastalari("cilt",s.id,soru.tip==="yildiz"?"3_ve_alti":d.secenek,null)}):undefined} style={{cursor:olumsuz?"pointer":undefined,background:olumsuz?"#fffbeb":undefined}}>
                          <td style={{padding:"3px 0",color:olumsuz?"#dc2626":"#555",fontWeight:olumsuz?600:400}}>{d.secenek}{olumsuz&&" 👆"}</td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#eff6ff",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.alexYuzde??0}%`,height:"100%",background:"#2563eb"}}/></div><span style={{fontWeight:700,color:"#2563eb",minWidth:26}}>%{d.alexYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#f3f0ff",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.sopranoYuzde??0}%`,height:"100%",background:"#7c3aed"}}/></div><span style={{fontWeight:700,color:"#7c3aed",minWidth:26}}>%{d.sopranoYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#ecfdf5",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.gulsahYuzde??0}%`,height:"100%",background:"#059669"}}/></div><span style={{fontWeight:700,color:"#059669",minWidth:26}}>%{d.gulsahYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#fffbeb",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.vesileYuzde??0}%`,height:"100%",background:"#d97706"}}/></div><span style={{fontWeight:700,color:"#d97706",minWidth:26}}>%{d.vesileYuzde??0}</span></div></td>
                          <td><div style={{display:"flex",alignItems:"center",gap:3}}><div style={{flex:1,background:"#fef2f2",borderRadius:4,height:7,overflow:"hidden",maxWidth:60}}><div style={{width:`${d.hanifeYuzde??0}%`,height:"100%",background:"#dc2626"}}/></div><span style={{fontWeight:700,color:"#dc2626",minWidth:26}}>%{d.hanifeYuzde??0}</span></div></td>
                        </tr>);
                      })}</tbody>
                    </table>
                    </div>
                  </div>);
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {soruDetay&&(
        <div onClick={()=>setSoruDetay(null)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.25)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",paddingTop:"10vh"}}>
          <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:14,padding:16,width:360,maxHeight:"65vh",overflowY:"auto",boxShadow:"0 10px 40px rgba(0,0,0,0.3)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
              <span style={{fontWeight:700,fontSize:14,color:"#dc2626"}}>{soruDetay.secenekLabel} seçenler ({soruDetay.hastalar.length})</span>
              <span onClick={()=>setSoruDetay(null)} style={{cursor:"pointer",color:"#999",fontSize:16,padding:"0 4px"}}>✕</span>
            </div>
            <div style={{fontSize:12,color:"#888",marginBottom:10}}>{soruDetay.metin}</div>
            {soruDetay.hastalar.length===0?(
              <div style={{color:"#aaa",fontSize:12,textAlign:"center",padding:16}}>Kimse yok.</div>
            ):soruDetay.hastalar.map((h,i)=>(
              <div key={i} style={{padding:"8px 10px",borderBottom:i<soruDetay.hastalar.length-1?"1px solid #f5f5f2":"none",fontSize:13}}>
                <div style={{fontWeight:600}}>{h.hasta} <span style={{fontWeight:400,color:"#dc2626",fontSize:12}}>{h.puan}/10</span></div>
                <div style={{fontSize:11,color:"#888"}}>{h.tarih} · {h.oda==="alex"?"Alex":h.oda==="soprano"?"Soprano":"—"}{h.randevuTarih&&` · Randevu: ${h.randevuTarih}`}{h.personel&&<span style={{color:"#7c3aed",fontWeight:600}}> · 👤 {h.personel}</span>}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,marginBottom:20,overflow:"hidden"}}>
        <div style={{padding:"12px 16px",background:"#f7f7f5",borderBottom:"1px solid #e8e6e0"}}>
          <span style={{fontWeight:600,fontSize:14}}>📅 Günlük Anket Gönderim İstatistiği (bugün dahil son 20 gün)</span>
        </div>
        {istatistikYukleniyor?(
          <div style={{padding:24,textAlign:"center",color:"#aaa",fontSize:13}}>Yükleniyor...</div>
        ):gunlukIstatistik.length===0?(
          <div style={{padding:24,textAlign:"center",color:"#aaa",fontSize:13}}>Veri bulunamadı.</div>
        ):(
          <div style={{maxHeight:340,overflowY:"auto"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{position:"sticky",top:0,background:"#fbfbfa"}}>
                  <th style={{textAlign:"left",padding:"8px 12px",color:"#888",fontWeight:600,fontSize:11,borderBottom:"1px solid #eee"}}>Tarih</th>
                  <th style={{textAlign:"right",padding:"8px 12px",color:"#888",fontWeight:600,fontSize:11,borderBottom:"1px solid #eee"}}>Toplam Hasta</th>
                  <th style={{textAlign:"right",padding:"8px 12px",color:"#888",fontWeight:600,fontSize:11,borderBottom:"1px solid #eee"}}>Anket Gönderilen</th>
                  <th style={{textAlign:"right",padding:"8px 12px",color:"#888",fontWeight:600,fontSize:11,borderBottom:"1px solid #eee"}}>Oran</th>
                </tr>
              </thead>
              <tbody>
                {gunlukIstatistik.map(g=>{
                  const oran=g.toplam>0?Math.round((g.gonderilen/g.toplam)*100):0;
                  return(
                    <tr key={g.tarih}>
                      <td style={{padding:"7px 12px",borderBottom:"1px solid #f5f5f2"}}>{g.tarih}</td>
                      <td style={{padding:"7px 12px",textAlign:"right",borderBottom:"1px solid #f5f5f2"}}>{g.toplam}</td>
                      <td style={{padding:"7px 12px",textAlign:"right",borderBottom:"1px solid #f5f5f2",color:"#16a34a",fontWeight:600}}>{g.gonderilen}</td>
                      <td style={{padding:"7px 12px",textAlign:"right",borderBottom:"1px solid #f5f5f2",color:oran>=70?"#16a34a":oran>=40?"#b45309":"#dc2626",fontWeight:600}}>%{oran}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(sekreterModu||filtre==="hepsi"||filtre==="yuksek")&&yuksekPuan.length>0&&(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,marginBottom:16,overflow:"hidden"}}>
          <div style={{padding:"12px 16px",background:"#fffbeb",borderBottom:"1px solid #fcd34d",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <span style={{fontWeight:600,color:"#92400e"}}>⭐ 9+ Puan Verenler — Google'a Yönlendir</span>
            <span style={{fontSize:12,color:"#888"}}>{yuksekPuan.length} kişi</span>
          </div>
          {yuksekPuan.map((a,i)=>(
            <div key={a.id} style={{padding:"12px 16px",borderBottom:i<yuksekPuan.length-1?"1px solid #f5f5f2":"none"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,marginBottom:6}}>
                <div>
                  <div style={{fontWeight:600,fontSize:14}}>{a.hasta||"Anonim"}</div>
                  <div style={{fontSize:12,color:"#888"}}>{a.tamamlama_tarih} · {a.anket_tipi==="lazer"?(a.oda==="alex"?"Alex Lazer":a.oda==="soprano"?"Soprano Lazer":"Lazer Epilasyon"):"Cilt/Karbon/Tüy"}{a.anket_tipi!=="lazer"&&a.oda&&<span style={{color:"#aaa"}}> ({a.oda==="alex"?"Alex":"Soprano"})</span>}{a.randevu_tarih&&<span style={{marginLeft:6,color:"#6366f1"}}>| Randevu: {a.randevu_tarih}</span>}{a.oda==="alex"&&randevuSaatMap.get(a.randevu_id)&&<span style={{marginLeft:6,color:"#7c3aed",fontWeight:600}}>| 👤 {alexPersoneliTahmini(a.randevu_tarih,randevuSaatMap.get(a.randevu_id))} (tahmini)</span>}{a.oda==="soprano"&&<span style={{marginLeft:6,color:"#7c3aed",fontWeight:600}}>| 👤 Hanife</span>}</div>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:10}}>
                  <span style={{background:"#f0fdf4",color:"#16a34a",fontWeight:700,fontSize:15,padding:"4px 12px",borderRadius:20}}>⭐ {a.puan}/10</span>
                  <button onClick={()=>googleGonder(a)} style={{...btnPrimary,fontSize:12,padding:"6px 14px",background:"#4285f4",whiteSpace:"nowrap"}}>Google'a Yönlendir</button>
                </div>
              </div>
              {!sekreterModu&&a.cevaplar&&Object.keys(a.cevaplar).length>0&&(
                <div style={{background:"#f0fdf4",borderRadius:8,padding:"8px 10px",fontSize:12,color:"#555"}}>
                  {Object.entries(a.cevaplar).map(([k,v])=>(
                    <div key={k} style={{marginBottom:4}}><strong style={{color:"#555"}}>{soruMetni(a.anket_tipi,k)}</strong><br/><span style={{color:"#333"}}>{String(v)}</span></div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {!sekreterModu&&(filtre==="hepsi"||filtre==="dusuk")&&dusukPuan.length>0&&(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
          <div style={{padding:"12px 16px",background:"#fff0f0",borderBottom:"1px solid #fca5a5"}}>
            <span style={{fontWeight:600,color:"#dc2626"}}>📋 Geri Bildirim Gerektirenler (8 ve altı)</span>
          </div>
          {dusukPuan.map((a,i)=>(
            <div key={a.id} style={{padding:"12px 16px",borderBottom:i<dusukPuan.length-1?"1px solid #f5f5f2":"none"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
                <div style={{fontWeight:600,fontSize:14}}>{a.hasta||"Anonim"}</div>
                <span style={{background:"#fee2e2",color:"#dc2626",fontWeight:700,fontSize:15,padding:"4px 12px",borderRadius:20}}>⭐ {a.puan}/10</span>
              </div>
              <div style={{fontSize:12,color:"#888",marginBottom:6}}>{a.tamamlama_tarih} · {a.anket_tipi==="lazer"?(a.oda==="alex"?"Alex Lazer":a.oda==="soprano"?"Soprano Lazer":"Lazer Epilasyon"):"Cilt/Karbon/Tüy"}{a.oda==="alex"&&randevuSaatMap.get(a.randevu_id)&&<span style={{marginLeft:6,color:"#7c3aed",fontWeight:600}}>| 👤 {alexPersoneliTahmini(a.randevu_tarih,randevuSaatMap.get(a.randevu_id))} (tahmini)</span>}{a.oda==="soprano"&&<span style={{marginLeft:6,color:"#7c3aed",fontWeight:600}}>| 👤 Hanife</span>}</div>
              {a.cevaplar&&Object.keys(a.cevaplar).length>0&&(
                <div style={{background:"#f7f7f5",borderRadius:8,padding:"8px 10px",fontSize:12,color:"#555"}}>
                  {Object.entries(a.cevaplar).map(([k,v])=>(
                    <div key={k} style={{marginBottom:4}}><strong style={{color:"#555"}}>{soruMetni(a.anket_tipi,k)}</strong><br/><span style={{color:"#333"}}>{String(v)}</span></div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      </>)}

      {anketler.length===0&&(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"3rem",textAlign:"center",color:"#aaa"}}>
          <div style={{fontSize:40,marginBottom:12}}>📋</div>
          <div style={{fontSize:15,fontWeight:500}}>Henüz tamamlanmış anket yok.</div>
        </div>
      )}
    </div>
  );
}

const GELMEDI_TAKIP_BASLANGIC="2026-07-16"; // Bu tarihten önceki randevular "Gelmedi" işaretlemesi düzgün tutulmadığı için istatistiğe dahil edilmiyor
function CiltBakimiSekme({randevular,setRandevular,aktifRol,showToast}){
  const CILT_BOLGELER=["Cilt Bakımı","Karbon","Tüy Sarartma","Forma"];
  
  // Bu haftanın Pazartesi'si ve Cumartesi'sini bul
  const bugun=new Date(today()+"T00:00:00");
  const gun=bugun.getDay();
  const fark=gun===0?-6:1-gun;
  const haftaPzt=new Date(bugun);haftaPzt.setDate(bugun.getDate()+fark);
  const haftaCmt=new Date(haftaPzt);haftaCmt.setDate(haftaPzt.getDate()+5);
  // Önceki 3 iş günü
  const onceki3=addDays(today(),-3);
  const baslangicTarih=`${haftaPzt.getFullYear()}-${String(haftaPzt.getMonth()+1).padStart(2,"0")}-${String(haftaPzt.getDate()).padStart(2,"0")}`;
  const enEskiTarih=baslangicTarih<onceki3?onceki3:baslangicTarih; // ikisinden erken olanı al (haftanın başı vs 3 gün önce)
  const bitisTarih=`${haftaCmt.getFullYear()}-${String(haftaCmt.getMonth()+1).padStart(2,"0")}-${String(haftaCmt.getDate()).padStart(2,"0")}`;

  const ciltRandevular=randevular.filter(r=>(r.bolgeler||[]).some(b=>CILT_BOLGELER.includes(b))&&r.tarih>=onceki3&&r.tarih<=bitisTarih).sort((a,b)=>b.tarih.localeCompare(a.tarih)||a.saat.localeCompare(b.saat));
  
  // Günlere göre grupla
  const gunler=new Map();
  ciltRandevular.forEach(r=>{
    if(!gunler.has(r.tarih))gunler.set(r.tarih,[]);
    gunler.get(r.tarih).push(r);
  });
  const gunListesi=[...gunler.entries()].sort((a,b)=>b[0].localeCompare(a[0]));

  async function uygulayiciAta(randevuId,personel){
    try{
      await sbUpdate("randevular",randevuId,{uygulayici:personel||null});
      setRandevular(prev=>prev.map(r=>r.id===randevuId?{...r,uygulayici:personel||null}:r));
    }catch(e){showToast("Hata: "+e.message,"error");}
  }

  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>🌸 Cilt Bakımı Randevuları</h2>
      <div style={{fontSize:12,color:"#888",marginBottom:14}}>Bu hafta ve önceki 3 günün cilt bakımı randevuları. Cilt bakımı uygulayıcısı Hanife'dir.</div>
      {gunListesi.length===0?(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2rem",textAlign:"center",color:"#aaa",fontSize:13}}>Bu dönemde cilt bakımı randevusu bulunamadı.</div>
      ):gunListesi.map(([tarih,liste])=>{
        const bugunMu=tarih===today();
        const gecmisMi=tarih<today();
        return(
          <div key={tarih} style={{marginBottom:16}}>
            <div style={{fontSize:13,fontWeight:700,color:bugunMu?"#6366f1":gecmisMi?"#aaa":"#333",marginBottom:8,display:"flex",alignItems:"center",gap:8}}>
              <span>{tarih}</span>
              {bugunMu&&<span style={{background:"#6366f1",color:"#fff",fontSize:10,padding:"2px 8px",borderRadius:10}}>Bugün</span>}
              <span style={{fontSize:11,color:"#888",fontWeight:400}}>{liste.length} randevu</span>
            </div>
            <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
              {liste.map((r,i)=>{
                const atanan=r.uygulayici==="Meltem"?"Meltem":"Hanife";
                return(
                <div key={r.id} style={{padding:"10px 14px",borderBottom:i<liste.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,opacity:gecmisMi?0.7:1}}>
                  <div style={{flex:1}}>
                    <div style={{fontWeight:600,fontSize:13}}>{r.hasta}</div>
                    <div style={{fontSize:12,color:"#888"}}>
                      {r.saat} · {r.sure}dk · {r.oda==="alex"?"Alex":"Soprano"} · {(r.bolgeler||[]).filter(b=>CILT_BOLGELER.includes(b)).join(", ")}
                      {r.durum&&<span style={{marginLeft:6,color:r.durum==="Gelmedi"?"#dc2626":"#16a34a",fontWeight:600}}>{r.durum}</span>}
                    </div>
                  </div>
                  <div style={{display:"flex",alignItems:"center",gap:8,flexShrink:0}}>
                    <select value={r.uygulayici||""} onChange={e=>uygulayiciAta(r.id,e.target.value)} style={{padding:"6px 10px",borderRadius:8,border:"1px solid #ddd",fontSize:12,fontWeight:600,color:r.uygulayici==="Meltem"?"#2563eb":"#7c3aed"}}>
                      <option value="">Hanife (varsayılan)</option>
                      {r.uygulayici==="Meltem"&&<option value="Meltem">Meltem (eski kayıt)</option>}
                    </select>
                    <span style={{fontSize:12,color:atanan==="Meltem"?"#2563eb":"#7c3aed",fontWeight:600,minWidth:50}}>👤 {atanan}</span>
                  </div>
                </div>);
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AlexProgramSekme({aktifRol}){
  // Referans: 2026-07-28 haftası Hazal sabahçı, Gülşah öğlenci. Her hafta değişir.
  const REF_TARIH=new Date("2026-07-28T00:00:00");
  const [override,setOverride]=useState(()=>{try{return JSON.parse(localStorage.getItem("kl_alex_program")||"{}");} catch{return{};}});
  
  function haftalar(){
    const sonuc=[];
    // Bu haftanın Pazartesi'sini bul
    const bugun=new Date(today()+"T00:00:00");
    const gun=bugun.getDay();
    const fark=gun===0?-6:1-gun;
    const baslangic=new Date(bugun);baslangic.setDate(bugun.getDate()+fark);
    // 9 hafta (≈2 ay) oluştur
    for(let i=0;i<9;i++){
      const pazartesi=new Date(baslangic);pazartesi.setDate(baslangic.getDate()+i*7);
      const cumartesi=new Date(pazartesi);cumartesi.setDate(pazartesi.getDate()+5);
      const pzKey=`${pazartesi.getFullYear()}-${String(pazartesi.getMonth()+1).padStart(2,"0")}-${String(pazartesi.getDate()).padStart(2,"0")}`;
      const cumKey=`${cumartesi.getFullYear()}-${String(cumartesi.getMonth()+1).padStart(2,"0")}-${String(cumartesi.getDate()).padStart(2,"0")}`;
      const haftaFarki=Math.round((pazartesi-REF_TARIH)/(7*86400000));
      const hazalSabahMi=(((haftaFarki%2)+2)%2)===0;
      const yeniDuzen=cumKey>=ALEX_YENI_DUZEN;
      const yd=alexHaftaDuzeni(cumKey);
      const varsayilanSabah=yeniDuzen?yd.sabah:hazalSabahMi?"Hazal":"Gülşah";
      const varsayilanOgle=yeniDuzen?yd.ogle:hazalSabahMi?"Gülşah":"Hazal";
      const gecerli=p=>PERSONELLER.includes(p)?p:null;
      const sabah=gecerli(override[pzKey]?.sabah)||varsayilanSabah;
      const ogle=gecerli(override[pzKey]?.ogle)||varsayilanOgle;
      sonuc.push({pzKey,cumKey,sabah,ogle,varsayilanSabah,varsayilanOgle,duzenlendi:!!override[pzKey]});
    }
    return sonuc;
  }
  const PERSONELLER=["Vesile","Gülşah"];
  const liste=haftalar();
  const duzenlenebilir=aktifRol==="yonetici"||aktifRol==="sorumlu";

  function degistir(pzKey,alan,deger){
    const yeni={...override,[pzKey]:{...override[pzKey],[alan]:deger}};
    setOverride(yeni);
    try{localStorage.setItem("kl_alex_program",JSON.stringify(yeni));}catch{}
  }

  function sifirla(pzKey){
    const yeni={...override};delete yeni[pzKey];
    setOverride(yeni);
    try{localStorage.setItem("kl_alex_program",JSON.stringify(yeni));}catch{}
  }


  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>📋 Alex Çalışma Programı</h2>
      <div style={{fontSize:12,color:"#888",marginBottom:14}}>Vesile ve Gülşah haftalık dönüşümlü çalışır. {today()>=YENI_SAAT_TARIH?"Sabah: 10:00-14:00 · Öğle arası: 14:00-15:00 · Öğleden sonra: 15:00-19:00":"Sabah: 09:00-14:00 · Öğle arası: 14:00-14:30 · Öğleden sonra: 14:30-19:30"}{!duzenlenebilir&&" · Değişiklik yapmak için Yönetici veya Sorumlu yetkisi gerekli."}</div>
      <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
          <thead>
            <tr style={{background:"#f7f7f5"}}>
              <th style={{textAlign:"left",padding:"10px 14px",fontWeight:600,fontSize:12,color:"#888",borderBottom:"1px solid #e8e6e0"}}>Hafta</th>
              <th style={{textAlign:"center",padding:"10px 14px",fontWeight:600,fontSize:12,color:"#2563eb",borderBottom:"1px solid #e8e6e0"}}>Sabah (09-14)</th>
              <th style={{textAlign:"center",padding:"10px 14px",fontWeight:600,fontSize:12,color:"#7c3aed",borderBottom:"1px solid #e8e6e0"}}>Öğle Sonrası (14:30-19:30)</th>
              {duzenlenebilir&&<th style={{width:60,borderBottom:"1px solid #e8e6e0"}}></th>}
            </tr>
          </thead>
          <tbody>
            {liste.map((h,i)=>{
              const gecmisMi=h.cumKey<today();
              return(
              <tr key={h.pzKey} style={{background:gecmisMi?"#fafaf8":h.pzKey<=today()&&h.cumKey>=today()?"#eef0ff":"#fff",opacity:gecmisMi?0.6:1}}>
                <td style={{padding:"10px 14px",borderBottom:"1px solid #f5f5f2",fontSize:12}}>
                  <div style={{fontWeight:600}}>{h.pzKey}</div>
                  <div style={{color:"#aaa",fontSize:11}}>→ {h.cumKey}</div>
                  {h.duzenlendi&&<span style={{fontSize:9,color:"#f59e0b",fontWeight:700}}>✏️ düzenlendi</span>}
                </td>
                <td style={{textAlign:"center",padding:"10px 14px",borderBottom:"1px solid #f5f5f2"}}>
                  {duzenlenebilir&&!gecmisMi?(
                    <select value={h.sabah} onChange={e=>{degistir(h.pzKey,"sabah",e.target.value);degistir(h.pzKey,"ogle",PERSONELLER.find(p=>p!==e.target.value));}} style={{padding:"6px 12px",borderRadius:8,border:"1px solid #ddd",fontSize:13,fontWeight:600,color:"#2563eb",textAlign:"center"}}>
                      {PERSONELLER.map(p=><option key={p} value={p}>{p}</option>)}
                    </select>
                  ):(
                    <span style={{fontWeight:600,color:"#2563eb"}}>{h.sabah}</span>
                  )}
                </td>
                <td style={{textAlign:"center",padding:"10px 14px",borderBottom:"1px solid #f5f5f2"}}>
                  {duzenlenebilir&&!gecmisMi?(
                    <select value={h.ogle} onChange={e=>{degistir(h.pzKey,"ogle",e.target.value);degistir(h.pzKey,"sabah",PERSONELLER.find(p=>p!==e.target.value));}} style={{padding:"6px 12px",borderRadius:8,border:"1px solid #ddd",fontSize:13,fontWeight:600,color:"#7c3aed",textAlign:"center"}}>
                      {PERSONELLER.map(p=><option key={p} value={p}>{p}</option>)}
                    </select>
                  ):(
                    <span style={{fontWeight:600,color:"#7c3aed"}}>{h.ogle}</span>
                  )}
                </td>
                {duzenlenebilir&&<td style={{textAlign:"center",padding:"10px 6px",borderBottom:"1px solid #f5f5f2"}}>{h.duzenlendi&&!gecmisMi&&<span onClick={()=>sifirla(h.pzKey)} title="Varsayılana döndür" style={{cursor:"pointer",fontSize:12,color:"#999"}}>↺</span>}</td>}
              </tr>);
            })}
          </tbody>
        </table>
      </div>
      <div style={{fontSize:11,color:"#aaa",marginTop:10}}>Not: Bu program tahmini personel atamalarında (anket istatistikleri vb.) kullanılır. Gerçek çalışma düzeni farklılık gösterebilir.</div>
    </div>
  );
}

function GelmeyenlerSekme({randevular,aktifRol,onDurumGuncelle}){
  const [aramaAdi,setAramaAdi]=useState("");
  const bugun=today();
  const dun=addDays(bugun,-1);

  // Tüm "Gelmedi" randevular — sadece takip başlangıç tarihinden itibaren (öncesi güvenilir değil)
  const gelmeyenler=randevular.filter(r=>r.durum==="Gelmedi"&&r.tarih>=GELMEDI_TAKIP_BASLANGIC).sort((a,b)=>b.tarih.localeCompare(a.tarih));

  // İsimle arama modu
  if(aramaAdi.trim().length>=2){
    const hastaGelmeyenler=gelmeyenler.filter(r=>r.hasta?.toLowerCase().includes(aramaAdi.toLowerCase()));
    return(
      <div>
        <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>🚫 Gelmeyenler</h2>
        <div style={{display:"flex",gap:8,marginBottom:16,alignItems:"center"}}>
          <input value={aramaAdi} onChange={e=>setAramaAdi(e.target.value)} placeholder="Hasta adı ile ara..." style={{...inputStyle,maxWidth:300}}/>
          <button onClick={()=>setAramaAdi("")} style={btnSecondary}>Tümünü Gör</button>
        </div>
        {hastaGelmeyenler.length===0?(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2rem",textAlign:"center",color:"#aaa"}}>Bu isimde gelmeyen hasta bulunamadı.</div>
        ):(
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
            <div style={{padding:"12px 16px",background:"#fee2e2",borderBottom:"1px solid #fca5a5"}}>
              <span style={{fontWeight:600,color:"#dc2626"}}>{hastaGelmeyenler[0]?.hasta}</span>
              <span style={{fontSize:13,color:"#888",marginLeft:8}}>toplam <strong>{hastaGelmeyenler.length}</strong> kez gelmedi</span>
            </div>
            {hastaGelmeyenler.map((r,i)=>(
              <div key={r.id} style={{padding:"10px 16px",borderBottom:i<hastaGelmeyenler.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{fontSize:13,fontWeight:500}}>{r.tarih} · {r.saat}</div>
                  <div style={{fontSize:12,color:"#888"}}>{r.oda==="alex"?"🟢 Alex":"🟣 Soprano"} · {r.sure}dk</div>
                  {r.bolgeler?.length>0&&<div style={{fontSize:11,color:"#bbb"}}>{r.bolgeler.join(" · ")}</div>}
                </div>
                <span style={{background:"#fee2e2",color:"#dc2626",fontSize:12,padding:"2px 8px",borderRadius:20,fontWeight:500}}>Gelmedi</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Aylık görünüm
  const aylar=[...new Set(gelmeyenler.map(r=>r.tarih.slice(0,7)))].sort().reverse();
  const [seciliAy,setSeciliAy]=useState(aylar[0]||bugun.slice(0,7));
  const ayGelmeyenler=gelmeyenler.filter(r=>r.tarih.startsWith(seciliAy));

  // Güne göre grupla
  const gunler={};
  ayGelmeyenler.forEach(r=>{
    if(!gunler[r.tarih])gunler[r.tarih]=[];
    gunler[r.tarih].push(r);
  });

  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>🚫 Gelmeyenler</h2>
      <div style={{display:"flex",gap:8,marginBottom:16,alignItems:"center",flexWrap:"wrap"}}>
        <input value={aramaAdi} onChange={e=>setAramaAdi(e.target.value)} placeholder="Hasta adı ile ara..." style={{...inputStyle,maxWidth:260}}/>
        <select value={seciliAy} onChange={e=>setSeciliAy(e.target.value)} style={{...inputStyle,width:"auto"}}>
          {aylar.map(ay=>{
            const [y,m]=ay.split("-");
            const ayAdi=new Date(y,m-1,1).toLocaleDateString("tr-TR",{month:"long",year:"numeric"});
            return <option key={ay} value={ay}>{ayAdi}</option>;
          })}
        </select>
        <span style={{fontSize:13,color:"#888"}}>Bu ayda toplam <strong>{ayGelmeyenler.length}</strong> gelmeyen</span>
      </div>

      {Object.keys(gunler).length===0?(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2rem",textAlign:"center",color:"#aaa"}}>Bu ayda gelmeyen yok.</div>
      ):(
        Object.entries(gunler).sort((a,b)=>b[0].localeCompare(a[0])).map(([tarih,randevular])=>(
          <div key={tarih} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,marginBottom:10,overflow:"hidden"}}>
            <div style={{padding:"10px 16px",background:"#f7f7f5",borderBottom:"1px solid #e8e6e0",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <span style={{fontWeight:600,fontSize:14}}>{formatDate(tarih)}</span>
              <div style={{display:"flex",gap:8}}>
                <span style={{background:"#fee2e2",color:"#dc2626",fontSize:12,padding:"2px 8px",borderRadius:20}}>Alex: {randevular.filter(r=>r.oda==="alex").length}</span>
                <span style={{background:"#ede9fe",color:"#5b3fa0",fontSize:12,padding:"2px 8px",borderRadius:20}}>Soprano: {randevular.filter(r=>r.oda==="soprano").length}</span>
              </div>
            </div>
            {randevular.map((r,i)=>(
              <div key={r.id} style={{padding:"10px 16px",borderBottom:i<randevular.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
                <div>
                  <div style={{fontWeight:500,fontSize:14}}>{r.hasta}</div>
                  <div style={{fontSize:12,color:"#888"}}>{r.oda==="alex"?"🟢 Alex":"🟣 Soprano"} · {r.saat} · {r.sure}dk</div>
                  {r.bolgeler?.length>0&&<div style={{fontSize:11,color:"#bbb"}}>{r.bolgeler.join(" · ")}</div>}
                </div>
                {(tarih===bugun||tarih===dun)&&(
                  <button onClick={()=>{if(window.confirm(`${r.hasta} için durumu "Seans" olarak değiştir?`))onDurumGuncelle(r.id,"Seans",r.odeme);}} style={{...btnSecondary,fontSize:12,padding:"4px 10px",color:"#16a34a",borderColor:"#86efac",whiteSpace:"nowrap",flexShrink:0}}>
                    Düzelt
                  </button>
                )}
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}

function benzerlik(s1,s2){
  // Levenshtein distance based similarity
  const a=s1.toUpperCase().replace(/[İI]/g,"I").replace(/[ĞG]/g,"G").replace(/[ŞS]/g,"S").replace(/[ÜU]/g,"U").replace(/[ÖO]/g,"O").replace(/[ÇC]/g,"C");
  const b=s2.toUpperCase().replace(/[İI]/g,"I").replace(/[ĞG]/g,"G").replace(/[ŞS]/g,"S").replace(/[ÜU]/g,"U").replace(/[ÖO]/g,"O").replace(/[ÇC]/g,"C");
  if(a===b) return 1;
  const m=a.length,n=b.length;
  const dp=Array.from({length:m+1},(_,i)=>Array.from({length:n+1},(_,j)=>i===0?j:j===0?i:0));
  for(let i=1;i<=m;i++) for(let j=1;j<=n;j++) dp[i][j]=a[i-1]===b[j-1]?dp[i-1][j-1]:1+Math.min(dp[i-1][j],dp[i][j-1],dp[i-1][j-1]);
  const dist=dp[m][n];
  const maxLen=Math.max(m,n);
  return maxLen===0?1:(maxLen-dist)/maxLen;
}

function RaporSekme({seciliTarih,randevular,aktifRol}){
  const KASA_URL="https://pwcyawsgjzjcydcisyvy.supabase.co";
  const KASA_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB3Y3lhd3NnanpqY3lkY2lzeXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNDA4MDEsImV4cCI6MjA5NDcxNjgwMX0.gnee9oYsFpxzdb_-H-JtRC2fU0Imj2Dajybt7or9a0Y";
  const [kasaSonuc,setKasaSonuc]=useState(null);
  const [kasaYukleniyor,setKasaYukleniyor]=useState(false);
  const [kasaTarihSecim,setKasaTarihSecim]=useState("ayni");
  const g=randevular.filter(r=>r.tarih===seciliTarih);
  const al=g.filter(r=>r.oda==="alex");const so=g.filter(r=>r.oda==="soprano");
  const gunSeanslar=g.filter(r=>r.durum==="Seans");
  const ertesin=addDays(seciliTarih,1);

  async function kasaKontrolYap(){
    setKasaYukleniyor(true);setKasaSonuc(null);
    const sonuc=[];
    for(const r of gunSeanslar){
      try{
        const tarihler=kasaTarihSecim==="her_ikisi"?[seciliTarih,ertesin]:[seciliTarih];
        let bulundu=false;
        for(const t of tarihler){
          const res=await fetch(`${KASA_URL}/rest/v1/hastalar?tarih=eq.${t}&select=ad`,{
            headers:{"Content-Type":"application/json","apikey":KASA_KEY,"Authorization":"Bearer "+KASA_KEY}
          });
          const data=await res.json();
          if(data&&Array.isArray(data)&&data.some(h=>benzerlik(h.ad||"",r.hasta||"")>=0.7)){bulundu=true;break;}
        }
        sonuc.push({hasta:r.hasta,oda:r.oda,saat:r.saat,kasada:bulundu});
      } catch(e){sonuc.push({hasta:r.hasta,oda:r.oda,saat:r.saat,kasada:false});}
    }
    setKasaSonuc(sonuc);setKasaYukleniyor(false);
  }
  function s(list){return{seans:list.filter(r=>r.durum==="Seans").length,kontrol:list.filter(r=>r.durum==="Rütuş").length,gelmedi:list.filter(r=>r.durum==="Gelmedi").length,nakit:list.filter(r=>r.odeme==="Nakit").length,kart:list.filter(r=>r.odeme==="Kart").length,eft:list.filter(r=>r.odeme==="EFT").length,alinmadi:list.filter(r=>r.odeme==="Ödeme Alınmadı").length,belirsiz:list.filter(r=>!r.odeme&&r.durum!=="Gelmedi").length};}
  const a=s(al),so2=s(so);
  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>Gün Sonu Raporu — {formatDate(seciliTarih)}</h2>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
        {[["🟢 Alex Lazer",a,"#2d6a35"],["🟣 Soprano / Cilt / Forma",so2,"#5b3fa0"]].map(([title,d,c])=>(
          <div key={title} style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.25rem"}}>
            <div style={{fontSize:14,fontWeight:600,color:c,marginBottom:14,paddingBottom:10,borderBottom:"1px solid #f0f0ec"}}>{title}</div>
            <div style={{fontSize:13,fontWeight:600,color:"#666",marginBottom:8}}>Durum</div>
            {[["Seans","seans","#2d6a35"],["Rütuş","kontrol","#b45309"],["Gelmedi","gelmedi","#dc2626"]].map(([l,k,cl])=>(<div key={k} style={{display:"flex",justifyContent:"space-between",marginBottom:6}}><span style={{fontSize:14,color:"#555"}}>{l}</span><span style={{fontSize:14,fontWeight:600,color:cl}}>{d[k]}</span></div>))}
            <div style={{borderTop:"1px solid #f0f0ec",marginTop:10,paddingTop:10}}>
              <div style={{fontSize:13,fontWeight:600,color:"#666",marginBottom:8}}>Ödeme</div>
              {[["Nakit","nakit"],["Kart","kart"],["EFT","eft"],["Alınmadı","alinmadi"],["Belirsiz","belirsiz"]].map(([l,k])=>(<div key={k} style={{display:"flex",justifyContent:"space-between",marginBottom:5}}><span style={{fontSize:13,color:"#666"}}>{l}</span><span style={{fontSize:13,fontWeight:d[k]>0?600:400,color:d[k]>0?"#333":"#bbb"}}>{d[k]}</span></div>))}
            </div>
            <div style={{background:"#f7f7f5",borderRadius:8,padding:"10px 12px",marginTop:10,display:"flex",justifyContent:"space-between"}}><span style={{fontSize:13,color:"#777"}}>Toplam</span><span style={{fontSize:16,fontWeight:700,color:c}}>{d.seans+d.kontrol+d.gelmedi}</span></div>
          </div>
        ))}
      </div>
      {aktifRol!=="sorumlu"&&<div style={{background:"#fffbeb",border:"1px solid #fcd34d",borderRadius:10,padding:14,marginTop:14,fontSize:13,color:"#78350f"}}>
        <strong>⚡ Çapraz Kontrol:</strong> Bugün toplam <strong>{al.filter(r=>r.durum!=="Gelmedi").length+so.filter(r=>r.durum!=="Gelmedi").length}</strong> işlem yapıldı.
      </div>}

      {/* Kasa Karşılaştırması */}
      <div style={{marginTop:16,background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.25rem"}}>
        <div style={{fontSize:14,fontWeight:600,color:"#333",marginBottom:12}}>💰 Kasa Karşılaştırması</div>
        <div style={{display:"flex",gap:8,marginBottom:12,alignItems:"center",flexWrap:"wrap"}}>
          <button onClick={()=>setKasaTarihSecim("ayni")} style={{...chipStyle(kasaTarihSecim==="ayni"),fontSize:12}}>Sadece o gün kasada ara</button>
          <button onClick={()=>setKasaTarihSecim("her_ikisi")} style={{...chipStyle(kasaTarihSecim==="her_ikisi"),fontSize:12}}>O gün + ertesi gün kasada ara</button>
          <button onClick={kasaKontrolYap} disabled={kasaYukleniyor||gunSeanslar.length===0} style={{...btnPrimary,fontSize:12,padding:"6px 14px",marginLeft:"auto"}}>
            {kasaYukleniyor?"Kontrol ediliyor...":"Kasayı Kontrol Et"}
          </button>
        </div>
        {gunSeanslar.length===0&&<div style={{fontSize:13,color:"#aaa"}}>Bu günde seans kaydı yok.</div>}
        {kasaSonuc&&(
          <div>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:12,color:"#888",marginBottom:8,padding:"0 4px"}}>
              <span>HASTA</span><span>DURUM</span>
            </div>
            {kasaSonuc.map((s,i)=>(
              <div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 12px",background:s.kasada?"#f0fdf4":"#fff0f0",border:`1px solid ${s.kasada?"#bbf7d0":"#fca5a5"}`,borderRadius:10,marginBottom:6}}>
                <div>
                  <div style={{fontWeight:600,fontSize:14}}>{s.hasta}</div>
                  <div style={{fontSize:12,color:"#888"}}>{s.oda==="alex"?"🟢 Alex":"🟣 Soprano"} · {s.saat}</div>
                </div>
                <div style={{fontSize:20}}>{s.kasada?"✅":"⚠️"}</div>
              </div>
            ))}
            <div style={{marginTop:10,padding:"10px 14px",background:"#fffbeb",border:"1px solid #fcd34d",borderRadius:10,fontSize:13,color:"#92400e"}}>
              ✅ Kasada: <strong>{kasaSonuc.filter(s=>s.kasada).length}</strong> &nbsp;|&nbsp;
              ⚠️ Kasada yok: <strong>{kasaSonuc.filter(s=>!s.kasada).length}</strong>
            </div>
          </div>
        )}
      </div>

      {aktifRol==="yonetici"&&(()=>{
        const CILT_BOLGELER_IST=["Cilt Bakımı","Karbon","Tüy Sarartma","Forma"];
        // Bu haftanın randevuları
        const bugunD=new Date(today()+"T00:00:00");
        const gunNo=bugunD.getDay();
        const pztFark=gunNo===0?-6:1-gunNo;
        const haftaPzt=addDays(today(),pztFark);
        const haftaCmt=addDays(haftaPzt,5);
        const haftaCilt=randevular.filter(r=>(r.bolgeler||[]).some(b=>CILT_BOLGELER_IST.includes(b))&&r.tarih>=haftaPzt&&r.tarih<=haftaCmt&&r.durum!=="Gelmedi");
        const haftaMeltem=haftaCilt.filter(r=>r.uygulayici==="Meltem").length;
        const haftaHanife=haftaCilt.length-haftaMeltem;
        // Bu ayın randevuları
        const ayBaslangic=today().slice(0,7)+"-01";
        const ayCilt=randevular.filter(r=>(r.bolgeler||[]).some(b=>CILT_BOLGELER_IST.includes(b))&&r.tarih>=ayBaslangic&&r.tarih<=today()&&r.durum!=="Gelmedi");
        const ayMeltem=ayCilt.filter(r=>r.uygulayici==="Meltem").length;
        const ayHanife=ayCilt.length-ayMeltem;
        return(
          <div style={{marginTop:16,background:"#fff",border:"1px solid #e9d5ff",borderRadius:12,padding:"1.25rem"}}>
            <div style={{fontSize:14,fontWeight:600,color:"#7c3aed",marginBottom:14}}>🌸 Cilt Bakımı İstatistiği (sadece Yönetici)</div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
              <div style={{background:"#fdf4ff",borderRadius:10,padding:"12px 14px"}}>
                <div style={{fontSize:12,color:"#888",marginBottom:6}}>Bu Hafta ({haftaPzt} → {haftaCmt})</div>
                <div style={{fontSize:20,fontWeight:700,color:"#7c3aed",marginBottom:8}}>Toplam: {haftaCilt.length}</div>
                <div style={{display:"flex",gap:12}}>
                  {haftaMeltem>0&&<div><span style={{fontSize:12,color:"#555"}}>Meltem:</span> <strong style={{color:"#2563eb"}}>{haftaMeltem}</strong></div>}
                  <div><span style={{fontSize:12,color:"#555"}}>Hanife:</span> <strong style={{color:"#7c3aed"}}>{haftaHanife}</strong></div>
                </div>
              </div>
              <div style={{background:"#fdf4ff",borderRadius:10,padding:"12px 14px"}}>
                <div style={{fontSize:12,color:"#888",marginBottom:6}}>Bu Ay ({today().slice(0,7)})</div>
                <div style={{fontSize:20,fontWeight:700,color:"#7c3aed",marginBottom:8}}>Toplam: {ayCilt.length}</div>
                <div style={{display:"flex",gap:12}}>
                  {ayMeltem>0&&<div><span style={{fontSize:12,color:"#555"}}>Meltem:</span> <strong style={{color:"#2563eb"}}>{ayMeltem}</strong></div>}
                  <div><span style={{fontSize:12,color:"#555"}}>Hanife:</span> <strong style={{color:"#7c3aed"}}>{ayHanife}</strong></div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

// ── LOG ──────────────────────────────────────────────────────────────────────
function EpilasyonLogSekme(){
  const [kayitlar,setKayitlar]=useState([]);
  const [yukleniyor,setYukleniyor]=useState(true);
  useEffect(()=>{
    let iptal=false;
    (async()=>{
      try{
        const r=await sbGet("epilasyon_duzenleme_log","order=id.desc");
        if(!iptal)setKayitlar(r);
      }catch(e){if(!iptal)setKayitlar([]);}
      if(!iptal)setYukleniyor(false);
    })();
    return()=>{iptal=true;};
  },[]);

  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:16}}>📋 Epilasyon Kartı Log</h2>
      <div style={{fontSize:12,color:"#888",marginBottom:14}}>Bir gün önceye ait epilasyon kayıtlarında yapılan sonradan düzenleme/ekleme işlemleri burada listelenir.</div>
      {yukleniyor?(
        <div style={{textAlign:"center",padding:24,color:"#aaa"}}>Yükleniyor...</div>
      ):kayitlar.length===0?(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"1.5rem",textAlign:"center",color:"#aaa",fontSize:13}}>Henüz kayıt yok.</div>
      ):(
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
          {kayitlar.map((k,i)=>(
            <div key={k.id} style={{padding:"12px 16px",borderBottom:i<kayitlar.length-1?"1px solid #f5f5f2":"none"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
                <span style={{fontWeight:600,fontSize:14}}>{k.hasta} <span style={{fontWeight:400,color:"#888",fontSize:12}}>— {k.bolge}</span></span>
                <span style={{fontSize:11,color:"#6366f1",fontWeight:600}}>{k.kullanici}</span>
              </div>
              <div style={{fontSize:12,color:"#666",marginBottom:4}}>
                Ziyaret tarihi: <b>{k.ziyaret_tarihi}</b> · {k.tip==="yeni_bolge"?"Sonradan bölge eklendi":"Düzenlendi"} · {k.kayit_tarih} {k.kayit_saat}
              </div>
              {k.tip==="duzenleme"&&(
                <div style={{fontSize:11,color:"#999"}}>
                  <div style={{color:"#dc2626"}}>Eski: {k.eski_deger}</div>
                  <div style={{color:"#16a34a"}}>Yeni: {k.yeni_deger}</div>
                </div>
              )}
              {k.tip==="yeni_bolge"&&(
                <div style={{fontSize:11,color:"#16a34a"}}>Eklenen: {k.yeni_deger}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LogSekme({randevular,silLog,gunIciLog}){
  const [aktifTab,setAktifTab]=useState("gunici");
  const tumLog=randevular.flatMap(r=>(r.log||[]).map(l=>({...l,hasta:r.hasta,tarih:r.tarih}))).sort((a,b)=>b.saat?.localeCompare(a.saat||"")||0);
  const bugunGunIci=gunIciLog.filter(g=>(g.degTarih||g.deg_tarih)===today());
  // Gün içi silmeler: randevu tarihi = silindiği tarih
  const bugun=today();
  const bugunSilinen=silLog.filter(s=>s.randevu_tarih===bugun&&s.sil_tarih===bugun);
  const ayBaslangic=bugun.slice(0,7);
  const buAySilinen=silLog.filter(s=>s.randevu_tarih&&s.sil_tarih&&s.randevu_tarih===s.sil_tarih&&s.sil_tarih.startsWith(ayBaslangic));
  return(
    <div>
      <h2 style={{fontSize:18,fontWeight:600,marginBottom:14}}>Yönetici Logu</h2>
      <div style={{display:"flex",gap:4,background:"#f0f0ed",padding:4,borderRadius:10,marginBottom:16,width:"fit-content"}}>
        {[["gunici","⚠️ Gün İçi",bugunGunIci.length],["gunicisilme","🚨 Gün İçi Silme",bugunSilinen.length],["islem","📋 İşlem Logu",0],["silme","🗑️ Silme Logu",silLog.length]].map(([k,l,badge])=>(
          <button key={k} onClick={()=>setAktifTab(k)} style={{padding:"7px 14px",border:"none",borderRadius:8,background:aktifTab===k?"#fff":"transparent",color:aktifTab===k?"#333":"#888",fontWeight:aktifTab===k?600:400,fontSize:13,cursor:"pointer",fontFamily:"inherit",boxShadow:aktifTab===k?"0 1px 3px rgba(0,0,0,0.1)":"none",whiteSpace:"nowrap"}}>
            {l}{badge>0&&<span style={{background:k==="gunici"?"#f59e0b":"#ef4444",color:"#fff",fontSize:10,fontWeight:700,padding:"1px 5px",borderRadius:20,marginLeft:5}}>{badge}</span>}
          </button>
        ))}
      </div>
      {aktifTab==="gunicisilme"&&(
        <div>
          {bugunSilinen.length>0&&(
            <div style={{background:"#fee2e2",border:"1px solid #fca5a5",borderRadius:10,padding:"10px 14px",marginBottom:12,fontSize:13,color:"#dc2626"}}>
              🚨 Bugün randevu günü olan <strong>{bugunSilinen.length}</strong> randevu silindi!
            </div>
          )}
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden",marginBottom:16}}>
            {bugunSilinen.length===0?<div style={{padding:"2rem",textAlign:"center",color:"#aaa"}}>✅ Bugün randevu günü silinen randevu yok.</div>:
            bugunSilinen.map((s,i)=>(
              <div key={i} style={{padding:"12px 16px",borderBottom:i<bugunSilinen.length-1?"1px solid #f5f5f2":"none",background:"#fff0f0"}}>
                <div style={{fontWeight:600,fontSize:14,color:"#dc2626"}}>{s.hasta||s.hasta_adi}</div>
                <div style={{fontSize:12,color:"#888",marginTop:2}}>
                  {s.randevu_tarih} · {s.randevu_saat} · {s.oda==="alex"?"🟢 Alex":"🟣 Soprano"}
                  {s.kullanic&&<span style={{marginLeft:8}}>Silen: <strong>{s.kullanic}</strong></span>}
                  {s.sil_saat&&<span style={{marginLeft:8,color:"#999"}}>{s.sil_saat}</span>}
                </div>
                {s.bolgeler?.length>0&&<div style={{fontSize:11,color:"#bbb",marginTop:2}}>{s.bolgeler.join(" · ")}</div>}
              </div>
            ))}
          </div>
          <div style={{fontSize:14,fontWeight:600,color:"#555",marginBottom:10}}>📅 Bu Ay Gün İçi Silmeler ({buAySilinen.length})</div>
          <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>
            {buAySilinen.length===0?<div style={{padding:"2rem",textAlign:"center",color:"#aaa"}}>Bu ay gün içi silme yok.</div>:
            buAySilinen.map((s,i)=>(
              <div key={i} style={{padding:"10px 16px",borderBottom:i<buAySilinen.length-1?"1px solid #f5f5f2":"none"}}>
                <div style={{fontWeight:600,fontSize:14}}>{s.hasta||s.hasta_adi}</div>
                <div style={{fontSize:12,color:"#888",marginTop:2}}>
                  {s.randevu_tarih} · {s.randevu_saat}
                  {s.kullanic&&<span style={{marginLeft:8}}>Silen: <strong>{s.kullanic}</strong></span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {aktifTab==="gunici"&&(bugunGunIci.length===0?<div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2rem",textAlign:"center",color:"#aaa"}}>✅ Bugün gün içi değişiklik yok.</div>:(
        <><div style={{background:"#fffbeb",border:"1px solid #fcd34d",borderRadius:10,padding:"10px 14px",marginBottom:12,fontSize:13,color:"#92400e"}}>⚠️ Bugün <strong>{bugunGunIci.length}</strong> randevu değiştirildi.</div>
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>{bugunGunIci.map((g,i)=>{const es=g.eskiSaat||g.eski_saat;const ys=g.yeniSaat||g.yeni_saat;const esu=g.eskiSure||g.eski_sure;const ysu=g.yeniSure||g.yeni_sure;return(<div key={g.id} style={{padding:"12px 16px",borderBottom:i<bugunGunIci.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",gap:10}}><div><div style={{fontWeight:600,fontSize:14,marginBottom:2}}>{g.hasta}</div><div style={{fontSize:12,color:"#666"}}>{g.oda==="alex"?"Alex":"Soprano"} · Saat: <b>{es}</b>→<b>{ys}</b> · Süre: <b>{esu}dk</b>→<b>{ysu}dk</b></div></div><div style={{textAlign:"right"}}><div style={{fontSize:12,fontWeight:600,color:"#6366f1"}}>{g.kullanic}</div><div style={{fontSize:11,color:"#aaa"}}>{g.degSaat||g.deg_saat}</div></div></div>);})}</div></>
      ))}
      {aktifTab==="islem"&&(<div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>{tumLog.length===0&&<div style={{padding:20,color:"#aaa",textAlign:"center"}}>Log yok.</div>}{tumLog.map((l,i)=>(<div key={i} style={{display:"flex",gap:12,padding:"10px 16px",borderBottom:"1px solid #f5f5f2",fontSize:13}}><span style={{color:"#aaa",minWidth:40}}>{l.saat}</span><span style={{color:"#6366f1",minWidth:70,fontWeight:500}}>{l.kullanici}</span><span style={{color:"#888",minWidth:60}}>{l.hasta}</span><span style={{color:"#444"}}>{l.islem}</span><span style={{marginLeft:"auto",color:"#bbb",fontSize:11}}>{l.tarih}</span></div>))}</div>)}
      {aktifTab==="silme"&&(silLog.length===0?<div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,padding:"2rem",textAlign:"center",color:"#aaa"}}>🗑️ Silinmiş randevu yok.</div>:(
        <><div style={{background:"#fff7ed",border:"1px solid #fed7aa",borderRadius:10,padding:"10px 14px",marginBottom:12,fontSize:13,color:"#9a3412"}}>⚠️ Toplam <strong>{silLog.length}</strong> randevu silinmiş.</div>
        <div style={{background:"#fff",border:"1px solid #e8e6e0",borderRadius:12,overflow:"hidden"}}>{silLog.map((s,i)=>{const rt=s.randevuTarih||s.randevu_tarih;const rs=s.randevuSaat||s.randevu_saat;const st=s.silTarih||s.sil_tarih;const ss=s.silSaat||s.sil_saat;return(<div key={s.id} style={{padding:"12px 16px",borderBottom:i<silLog.length-1?"1px solid #f5f5f2":"none",display:"flex",justifyContent:"space-between",gap:10}}><div><div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}><span style={{fontWeight:600,fontSize:14,color:"#dc2626"}}>{s.hasta}</span><span style={{background:"#fee2e2",color:"#dc2626",fontSize:11,padding:"1px 7px",borderRadius:20}}>Silindi</span></div><div style={{fontSize:12,color:"#666"}}>{s.oda==="alex"?"Alex":"Soprano"} · {rt} {rs} · {s.sure}dk{s.durum?" · "+s.durum:""}{s.odeme?" · "+s.odeme:""}</div>{s.bolgeler?.length>0&&<div style={{display:"flex",gap:4,flexWrap:"wrap",marginTop:4}}>{s.bolgeler.map(b=><span key={b} style={{background:"#f3f4f6",color:"#6b7280",fontSize:11,padding:"1px 7px",borderRadius:20}}>{b}</span>)}</div>}</div><div style={{textAlign:"right"}}><div style={{fontSize:12,fontWeight:600,color:"#6366f1"}}>{s.kullanic}</div><div style={{fontSize:11,color:"#aaa"}}>{st} {ss}</div></div></div>);})}</div></>
      ))}
    </div>
  );
}

// ── ŞİFRE MODAL ──────────────────────────────────────────────────────────────
function SifreModal({hedef,aktifRol,onBasari,onKapat}){
  const [sifre,setSifre]=useState("");const [hata,setHata]=useState(false);const [deneme,setDeneme]=useState(0);
  useEffect(()=>{const fn=e=>{if(e.key==="Escape")onKapat();};window.addEventListener("keydown",fn);return()=>window.removeEventListener("keydown",fn);},[]);
  function kontrol(){
    const dogruSifre=(hedef==="dashboard"||hedef==="anket_sonuc"||hedef==="epilasyon_log")&&aktifRol==="sorumlu"?"5555":hedef==="anket_sonuc"?"SON26":"SON26";
    if(sifre===dogruSifre){setHata(false);onBasari();}else{setHata(true);setDeneme(d=>d+1);setSifre("");}
  }
  const baslik=hedef==="rapor"?"📊 Rapor":hedef==="log"?"📋 Log":hedef==="anket_sonuc"?"📊 Anket Sonuçları":"📅 Boş Randevular";
  return(
    <div onClick={onKapat} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:2000,padding:16}}>
      <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:16,padding:"2rem",width:"100%",maxWidth:360,boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
        <div style={{textAlign:"center",marginBottom:20}}>
          <div style={{fontSize:36,marginBottom:8}}>🔒</div>
          <div style={{fontSize:17,fontWeight:600,color:"#1a1a2e"}}>{aktifRol==="sorumlu"?"Sorumlu Girişi":"Yönetici Girişi"}</div>
          <div style={{fontSize:13,color:"#888",marginTop:4}}>{baslik} bölümüne erişmek için şifre gerekli</div>
        </div>
        <input autoFocus type="password" value={sifre} onChange={e=>{setSifre(e.target.value);setHata(false);}} onKeyDown={e=>{if(e.key==="Enter")kontrol();}} placeholder="Şifrenizi girin" style={{...inputStyle,textAlign:"center",fontSize:18,letterSpacing:4,border:hata?"1.5px solid #dc2626":"1px solid #ddd",marginBottom:8}}/>
        {hata&&<div style={{fontSize:12,color:"#dc2626",textAlign:"center",marginBottom:10}}>❌ Yanlış şifre{deneme>=3?" — yöneticinize danışın":""}</div>}
        <div style={{display:"flex",gap:8,marginTop:8}}>
          <button onClick={kontrol} style={{...btnPrimary,flex:1}}>Giriş Yap</button>
          <button onClick={onKapat} style={{...btnSecondary,flex:1}}>İptal</button>
        </div>
      </div>
    </div>
  );
}

// ── MODAL ────────────────────────────────────────────────────────────────────
function ModalWrapper({children,onClose}){
  useEffect(()=>{const fn=e=>{if(e.key==="Escape")onClose();};window.addEventListener("keydown",fn);return()=>window.removeEventListener("keydown",fn);},[]);
  return(
    <div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16}}>
      <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:16,padding:"1.5rem",width:"100%",maxWidth:560,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
        {children}
      </div>
    </div>
  );
}

// ── BEKLEYEN HASTA TAKİP ─────────────────────────────────────────────────────
// Alex/Soprano: randevular tablosundan otomatik. Dr İşlem: sekreter her sabah doktor takviminden elle girer.
// Geliş bilgisi hasta_gelis tablosunda tutulur; Supabase Realtime ile tüm ekranlara anında yansır.
// Realtime bağlantısı koparsa 20 sn'de bir sadece bugünün küçük hasta_gelis listesini çeker.
function suanSaatTR(){
  return new Intl.DateTimeFormat("tr-TR",{timeZone:"Europe/Istanbul",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date());
}
function bhNormalize(s){return (s||"").toString().trim().toLocaleLowerCase("tr").replace(/[ıi̇]/g,"i").replace(/ş/g,"s").replace(/ğ/g,"g").replace(/ü/g,"u").replace(/ö/g,"o").replace(/ç/g,"c");}
function bhSaatDuzelt(s){
  const m=(s||"").toString().trim().match(/^(\d{1,2})[:.](\d{2})/);
  if(!m)return null;
  const h=Number(m[1]),dk=Number(m[2]);
  if(h>23||dk>59)return null;
  return `${String(h).padStart(2,"0")}:${String(dk).padStart(2,"0")}`;
}
function bhTarihDuzelt(s){
  const t=(s||"").toString().trim();
  if(/^\d{4}-\d{2}-\d{2}$/.test(t))return t;
  const m=t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  return m?`${m[3]}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`:null;
}
// .xlsx = zip. Ek kütüphane olmadan tarayıcının kendi DecompressionStream'i ile açılır.
async function bhZipOku(buf){
  const dv=new DataView(buf);let eocd=-1;
  for(let i=buf.byteLength-22;i>=Math.max(0,buf.byteLength-65557);i--){if(dv.getUint32(i,true)===0x06054b50){eocd=i;break;}}
  if(eocd<0)throw new Error("Geçerli bir Excel (.xlsx) dosyası değil");
  const adet=dv.getUint16(eocd+10,true);let p=dv.getUint32(eocd+16,true);
  const cikti={};
  for(let k=0;k<adet;k++){
    if(dv.getUint32(p,true)!==0x02014b50)break;
    const yontem=dv.getUint16(p+10,true),boyut=dv.getUint32(p+20,true),adLen=dv.getUint16(p+28,true),ekLen=dv.getUint16(p+30,true),yorumLen=dv.getUint16(p+32,true),yerel=dv.getUint32(p+42,true);
    const ad=new TextDecoder().decode(new Uint8Array(buf,p+46,adLen));
    p+=46+adLen+ekLen+yorumLen;
    const veri=new Uint8Array(buf,yerel+30+dv.getUint16(yerel+26,true)+dv.getUint16(yerel+28,true),boyut);
    if(yontem===0)cikti[ad]=veri;
    else if(yontem===8){const akis=new Blob([veri]).stream().pipeThrough(new DecompressionStream("deflate-raw"));cikti[ad]=new Uint8Array(await new Response(akis).arrayBuffer());}
  }
  return cikti;
}
async function bhXlsxSatirlar(file){
  const dosyalar=await bhZipOku(await file.arrayBuffer());
  const xml=a=>dosyalar[a]?new DOMParser().parseFromString(new TextDecoder("utf-8").decode(dosyalar[a]),"application/xml"):null;
  const ss=xml("xl/sharedStrings.xml");
  const paylasilan=ss?[...ss.getElementsByTagName("si")].map(si=>[...si.getElementsByTagName("t")].map(t=>t.textContent).join("")):[];
  const sayfa=Object.keys(dosyalar).filter(k=>/^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
  const sh=xml(sayfa);if(!sh)throw new Error("Excel sayfası bulunamadı");
  const satirlar=[];
  for(const row of sh.getElementsByTagName("row")){
    const h=[];
    for(const c of row.getElementsByTagName("c")){
      let col=0;for(const ch of (c.getAttribute("r")||"").replace(/\d+/g,""))col=col*26+(ch.charCodeAt(0)-64);
      col=col>0?col-1:h.length;
      const t=c.getAttribute("t"),v=c.getElementsByTagName("v")[0]?.textContent??"";
      h[col]=t==="s"?(paylasilan[Number(v)]??""):t==="inlineStr"?[...c.getElementsByTagName("t")].map(x=>x.textContent).join(""):v;
    }
    satirlar.push(Array.from(h,x=>x??""));
  }
  return satirlar;
}
// DoktorTakvimi "randevulara genel bakış" Excel'i: Tarih | Hasta/Danışan | Hizmetler | Tutar | Kaynak | Durum
// Dosyada saat yok; ileride saatli gelirse (tarih+saat hücresi veya "Saat" kolonu) otomatik okunur.
function bhDoktorTakvimiOku(satirlar){
  const bi=satirlar.findIndex(r=>r.some(x=>bhNormalize(x).startsWith("hasta")));
  if(bi<0)throw new Error("'Hasta/Danışan' başlığı bulunamadı. DoktorTakvimi 'randevulara genel bakış' dosyası mı?");
  const b=satirlar[bi].map(bhNormalize);
  const idx=(...a)=>b.findIndex(x=>a.some(y=>x.startsWith(y)));
  const iT=idx("tarih"),iH=idx("hasta"),iI=idx("hizmet","islem"),iD=idx("durum"),iS=idx("saat","baslangic");
  const kayitlar=[];
  satirlar.slice(bi+1).forEach(r=>{
    const hasta=(r[iH]||"").toString().trim().replace(/\s+/g," ");if(!hasta)return;
    const ham=(iT>=0?r[iT]:"").toString().trim();
    let tarih=null,saat=null;
    if(/^\d+(\.\d+)?$/.test(ham)&&Number(ham)>30000){
      const n=Number(ham);tarih=new Date(Math.round((n-25569)*86400000)).toISOString().slice(0,10);
      const dk=Math.round((n%1)*1440);if(dk>0)saat=minToTime(dk);
    }else{const [d,sa]=ham.split(/\s+/);tarih=bhTarihDuzelt(d);saat=bhSaatDuzelt(sa||"");}
    if(!saat&&iS>=0)saat=bhSaatDuzelt(r[iS]);
    const islem=iI>=0?(r[iI]||"").toString().trim():"";
    kayitlar.push({tarih,saat:saat||"",hasta:hasta.toLocaleUpperCase("tr"),islem:bhNormalize(islem)==="randevu"?"":islem,tel:"",notlar:"",durum:iD>=0?(r[iD]||"").toString().trim():"",sure:""});
  });
  return kayitlar;
}
// DoktorTakvimi "Randevu listesi" yazdırma sayfası → "PDF olarak kaydet" çıktısı.
// Kolonlar: Saat | Hasta / Danışan | Telefon | Sigorta | Hizmet | Notlar  (hücreler ortalı, bazıları 2 satır)
// pdf.js ilk kullanımda CDN'den yüklenir — package.json değişmez.
const BH_PDFJS="https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/";
let bhPdfjsSozu=null;
function bhPdfjsYukle(){
  if(!bhPdfjsSozu){
    bhPdfjsSozu=import(/* @vite-ignore */ BH_PDFJS+"pdf.min.mjs").then(m=>{m.GlobalWorkerOptions.workerSrc=BH_PDFJS+"pdf.worker.min.mjs";return m;})
      .catch(e=>{bhPdfjsSozu=null;throw new Error("PDF okuyucu yüklenemedi (internet bağlantısı?)");});
  }
  return bhPdfjsSozu;
}
async function bhDoktorTakvimiPdfOku(file){
  const pdfjs=await bhPdfjsYukle();
  const doc=await pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())}).promise;
  let tarih=null,sinirlar=null;
  const kayitlar=[];
  for(let sn=1;sn<=doc.numPages;sn++){
    const sayfa=await doc.getPage(sn);
    const ic=await sayfa.getTextContent();
    // 1) Aynı satırda bitişik parçaları birleştir (kelime kelime gelen metinler tek hücre olsun)
    const ogeler=ic.items.filter(it=>it.str&&it.str.trim()).map(it=>({x:it.transform[4],y:it.transform[5],w:it.width,s:it.str}))
      .sort((a,b)=>Math.abs(b.y-a.y)>2?b.y-a.y:a.x-b.x);
    const parcalar=[];
    ogeler.forEach(o=>{
      const son=parcalar[parcalar.length-1];
      if(son&&Math.abs(son.y-o.y)<=2&&o.x-(son.x+son.w)<6){son.s+=(o.x-(son.x+son.w)>0.8&&!son.s.endsWith(" ")&&!o.s.startsWith(" ")?" ":"")+o.s;son.w=o.x+o.w-son.x;}
      else parcalar.push({...o});
    });
    parcalar.forEach(p=>{p.s=p.s.replace(/\s+/g," ").trim();p.cx=p.x+p.w/2;});
    if(!tarih){const t=parcalar.map(p=>p.s.match(/(\d{2})[./](\d{2})[./](\d{4})/)&&/randevu/i.test(p.s)?p.s.match(/(\d{2})[./](\d{2})[./](\d{4})/):null).find(Boolean);if(t)tarih=`${t[3]}-${t[2]}-${t[1]}`;}
    // 2) Kolon sınırları: başlık merkezlerinin orta noktaları (başlık sadece 1. sayfada)
    if(!sinirlar){
      const bul=re=>parcalar.find(p=>re.test(bhNormalize(p.s)));
      const b=[bul(/^saat$/),bul(/^hasta/),bul(/^telefon$/),bul(/^sigorta$/),bul(/^hizmet/),bul(/^not/)];
      if(b.some(x=>!x))continue;
      const bY=b[0].y;
      const m=b.map(x=>x.cx);
      sinirlar={y:bY,orta:m.slice(0,-1).map((c,i)=>(c+m[i+1])/2)};
      parcalar.splice(0,parcalar.length,...parcalar.filter(p=>p.y<bY-2));
    }
    const kolon=p=>{let i=0;while(i<sinirlar.orta.length&&p.cx>sinirlar.orta[i])i++;return i;};// 0 saat,1 hasta,2 tel,3 sigorta,4 hizmet,5 not
    // 3) Satırlar: saat kolonundaki SS:DD parçaları; diğer parçalar en yakın saat satırına
    const satirlar=parcalar.filter(p=>kolon(p)===0&&/^\d{1,2}:\d{2}$/.test(p.s)).map(p=>({y:p.y,saat:bhSaatDuzelt(p.s),h:[[],[],[],[],[],[]]}));
    if(!satirlar.length)continue;
    parcalar.forEach(p=>{
      const k=kolon(p);if(k===0)return;
      let en=null,fark=1e9;satirlar.forEach(r=>{const d=Math.abs(r.y-p.y);if(d<fark){fark=d;en=r;}});
      if(en&&fark<=18)en.h[k].push(p);
    });
    satirlar.forEach(r=>{
      const birlestir=(k,ayrac=" ")=>r.h[k].sort((a,b)=>b.y-a.y).map(p=>p.s).join(ayrac).trim();
      const hasta=birlestir(1);if(!hasta)return;
      const hizmet=birlestir(4);
      // İsim olduğu gibi alınır: DoktorTakvimi bu listede büyük "I"yı "i" yapıyor (YILDIRIM → Yildirim),
      // tekrar büyütmek YİLDİRİM gibi hatalı sonuç verir.
      kayitlar.push({tarih,saat:r.saat||"",hasta,tel:birlestir(2,"").replace(/\s/g,""),islem:bhNormalize(hizmet)==="randevu"?"":hizmet,notlar:birlestir(5),durum:"",sure:""});
    });
  }
  if(!sinirlar)throw new Error("Başlık satırı (Saat / Hasta / Telefon / Hizmet) bulunamadı. DoktorTakvimi 'Randevu listesi' çıktısı mı?");
  return kayitlar.map(k=>({...k,tarih:k.tarih||tarih}));
}
const BH_KREM_VARSAYILAN=30;
// Uyuşma kuralları (klinik listesi). erken:true → hasta krem için randevudan bu kadar önce gelir.
// Sıra önemli: ilk eşleşen kural geçerli. null = krem yok.
// Uyuşma hedef süreleri (klinik listesi). Kremi sürme kararı doktorda; bu tablo sadece sayacın hedefini verir.
// Sıra önemli: ilk eşleşen geçerli. null = hedef yok (tuş yine basılabilir, sayaç hedefsiz sayar).
const BH_KREM_KURALLARI=[
  [/kontrol/,null],
  [/botoks/,s=>/koltuk|\bel\b|\beller\b/.test(s)?{sure:20}:null],
  [/altin ?igne|morpheus/,{sure:45}],
  [/fraxis|fraksiyonel/,{sure:45}],
  [/mezo|matrix|lifting|somon|dna|pdrn|\basi(si)?\b/,s=>/goz/.test(s)?{sure:15}:{sure:45}],
  [/dudak.*dolgu|dolgu.*dudak/,{sure:15}],
];
function bhKremKurali(islem){
  const n=bhNormalize(islem);
  for(const [re,sonuc] of BH_KREM_KURALLARI){if(re.test(n))return typeof sonuc==="function"?sonuc(n):sonuc;}
  return null;
}
const BH_KREM_SURELER=[15,20,30,40,45,60];
const BH_SURELER=[10,15,20,30,45,60,90];

const BH_ODALAR=[["alex","🟢 Alex"],["soprano","🟣 Soprano"],["dr","🩺 Dr İşlem"],["tumu","📋 Tümü"]];
const BH_ODA_ETIKET={alex:["Alex","#166534","#dcfce7"],soprano:["Soprano","#5b21b6","#ede9fe"],dr:["Dr","#0f766e","#ccfbf1"]};
const BhOdaRozet=({oda})=>{const e=BH_ODA_ETIKET[oda];return e?<span style={{fontSize:13,fontWeight:800,color:e[1],background:e[2],padding:"3px 8px",borderRadius:5,marginRight:6,verticalAlign:"middle",whiteSpace:"nowrap"}}>{e[0]}</span>:null;};

function BekleyenHastaSekme({randevular,aktifRol,aktifKullanici,showToast}){
  const [tarih,setTarih]=useState(today());
  const [gelisler,setGelisler]=useState([]);
  const [yukleniyor,setYukleniyor]=useState(true);
  const [canli,setCanli]=useState(false);
  const [tamEkran,setTamEkran]=useState(false);
  const [saatSimdi,setSaatSimdi]=useState(suanSaatTR());
  const [islemde,setIslemde]=useState(null);
  const [manuel,setManuel]=useState({saat:"",hasta:"",islem:"",notlar:"",sure:""});
  const [excelOnizleme,setExcelOnizleme]=useState(null);
  const [ekleniyor,setEkleniyor]=useState(false);
  // Dr Duygu sisteminden: TC / doğum tarihi eksik olan Dr İşlem randevuları (sadece "eksik mi" bilgisi gelir, TC'nin kendisi gelmez)
  const [drEksik,setDrEksik]=useState({});
  useEffect(()=>{
    let iptal=false;
    async function cek(){
      try{
        const r=await fetch(`${DR_URL}/rest/v1/dr_bekleyen_eksik_ozet?tarih=eq.${tarih}&select=dr_randevu_id,tc_eksik,dogum_eksik`,{headers:DR_HDR()});
        if(!r.ok)return;
        const d=await r.json();
        const m={};
        d.forEach(x=>{m[x.dr_randevu_id]=[x.tc_eksik&&"TC kimlik no",x.dogum_eksik&&"doğum tarihi"].filter(Boolean).join(", ");});
        if(!iptal)setDrEksik(m);
      }catch{}
    }
    setDrEksik({});
    cek();
    const t=setInterval(cek,60000);
    return()=>{iptal=true;clearInterval(t);};
  },[tarih]);
  const eksikMetni=s=>(s&&s.oda==="dr"&&s.dr_randevu_id&&drEksik[s.dr_randevu_id])||"";
  // VIP: Dr. randevusu olan satırlar için (Dr. sitesiyle aynı kriterler)
  const [vipHarita,setVipHarita]=useState({});
  const drIdAnahtar=[...new Set(gelisler.filter(g=>g.dr_randevu_id).map(g=>g.dr_randevu_id))].sort().join(",");
  useEffect(()=>{
    if(!drIdAnahtar){setVipHarita({});return;}
    let iptal=false;
    vipHesapla(drIdAnahtar.split(",")).then(m=>{if(!iptal)setVipHarita(m);}).catch(()=>{});
    return()=>{iptal=true;};
  },[drIdAnahtar]);
  const vipOf=s=>(s&&s.dr_randevu_id&&vipHarita[s.dr_randevu_id])||null;

  const saatInputRef=useRef(null);
  const [personelOda,setPersonelOda]=useState(()=>{try{return window.localStorage.getItem("kl_bh_oda")||null;}catch{return null;}});
  const kapRef=useRef(null);
  useEffect(()=>{ // yanıp sönen ❗ için animasyon tanımı (bir kez)
    if(document.getElementById("bh-anim"))return;
    const st=document.createElement("style");st.id="bh-anim";
    st.textContent="@keyframes bhYanip{0%{opacity:1}100%{opacity:0}}";
    document.head.appendChild(st);
  },[]);
  // Telefon/küçük ekran: ≤768px → kart görünümü (masaüstü tablo aynen kalır)
  const [mobil,setMobil]=useState(()=>{try{return window.matchMedia("(max-width: 768px)").matches;}catch{return false;}});
  const [acikKart,setAcikKart]=useState(null);
  useEffect(()=>{
    let mq;try{mq=window.matchMedia("(max-width: 768px)");}catch{return;}
    const fn=e=>setMobil(e.matches);
    mq.addEventListener?mq.addEventListener("change",fn):mq.addListener(fn);
    return()=>{mq.removeEventListener?mq.removeEventListener("change",fn):mq.removeListener(fn);};
  },[]);

  const login=aktifKullanici?.login_name||"";
  // Tüm roller Geldi / İptal / Alındı / Krem yapabilir (ekip birbirine yardım ediyor); kimin bastığı kaydedilir
  const gelisIsaretleyebilir=aktifRol==="sekreter"||aktifRol==="yonetici"||aktifRol==="sorumlu"||aktifRol==="personel";
  const drDuzenleyebilir=aktifRol==="sekreter"||aktifRol==="yonetici"||aktifRol==="sorumlu"||aktifRol==="personel";

  // Uygulayıcının odası: kullanicilar.oda kolonundan; yoksa ekranda bir kez seçilir
  useEffect(()=>{
    if(aktifRol!=="personel"||!login)return;
    let iptal=false;
    sbGet("kullanicilar",`login_name=eq.${encodeURIComponent(login)}&select=id,oda`).then(d=>{
      const oda=d?.[0]?.oda;
      if(!iptal&&(oda==="alex"||oda==="soprano"||oda==="dr")){setPersonelOda(oda);try{window.localStorage.setItem("kl_bh_oda",oda);}catch{}}
    }).catch(()=>{});
    return()=>{iptal=true;};
  },[aktifRol,login]);

  // Herkes tüm odaları görür (ekip birbirine yardım ediyor); uygulayıcının odası sadece açılış sekmesini belirler
  const gorunenOdalar=BH_ODALAR;
  const [aktifOda,setAktifOda]=useState(()=>aktifRol==="yonetici"?"dr":"alex");
  useEffect(()=>{if(aktifRol==="personel"&&personelOda)setAktifOda(personelOda);},[aktifRol,personelOda]);

  // ── Clinic2026 Dr Randevu Otomatik Senkron ──
  const [drOtoYukleniyor, setDrOtoYukleniyor] = useState(false);
  const [drOtoHata, setDrOtoHata] = useState(null);
  const drSenkronRef = useRef(false);
  // Sekreter tarafından elle silinen dr randevu id'leri — tekrar eklenmesini engeller
  const drSilinenlerRef = useRef(new Set(JSON.parse(localStorage.getItem("dr_silinenler_"+tarih)||"[]")));
  const gelislerRef = useRef(gelisler);
  useEffect(() => { gelislerRef.current = gelisler; }, [gelisler]);
  const drCalisiyorRef = useRef(false);
  const drOtomatikSenkron = useCallback(async () => {
    if (drSenkronRef.current || drCalisiyorRef.current) return;
    drCalisiyorRef.current = true;
    drSenkronRef.current = true;
    setDrOtoYukleniyor(true); setDrOtoHata(null);
    try {
      const drList = await drRandevulariCek(tarih);
      // Eklemeden önce veritabanından güncel listeyi çek (kopya engeli)
      const dbMevcut = await sbGet("hasta_gelis", `oda=eq.dr&tarih=eq.${tarih}&dr_randevu_id=not.is.null&select=id,dr_randevu_id`);
      const dbDrIds = new Set(dbMevcut.map(g => g.dr_randevu_id));
      // İptal/silinen randevuları hasta_gelis'ten kaldır
      const drIdSet = new Set(drList.map(d => d.drRandevuId));
      const silinecekler = dbMevcut.filter(g => !drIdSet.has(g.dr_randevu_id));
      for (const s of silinecekler) {
        try { await sbDelete("hasta_gelis", s.id); } catch(e) { console.error("Dr silme hatası:", e); }
      }
      if (silinecekler.length > 0) {
        const silinenIds = new Set(silinecekler.map(s => s.id));
        setGelisler(g => g.filter(x => !silinenIds.has(x.id)));
        showToast(`🗑️ ${silinecekler.length} iptal randevu kaldırıldı`);
      }
      if (!drList.length) { setDrOtoYukleniyor(false); return; }
      const yeniKayitlar = drList.filter(d => !dbDrIds.has(d.drRandevuId) && !drSilinenlerRef.current.has(d.drRandevuId));
      if (yeniKayitlar.length > 0) {
        const kaydeden = login || ROLLER[aktifRol];
        const eklenen = await sbInsert("hasta_gelis", yeniKayitlar.map(k => ({
          tarih: k.tarih, saat: k.saat, hasta: k.hasta, islem: k.islem, tel: k.tel || null,
          notlar: k.notlar || null, sure: null, oda: "dr", geldi: false, kaynak: "clinic2026",
          kaydeden, dr_randevu_id: k.drRandevuId
        })));
        setGelisler(g => [...g, ...eklenen.filter(e => e.tarih === tarih && !g.some(y => y.id === e.id))]);
        showToast(`🩺 ${eklenen.length} Dr randevusu otomatik eklendi`);
      }
    } catch (e) { console.error("Dr senkron hatası:", e); setDrOtoHata(e.message); }
    finally { setDrOtoYukleniyor(false); drCalisiyorRef.current = false; }
  }, [tarih, login, aktifRol]);
  useEffect(() => {
    drSenkronRef.current = false;
    try { drSilinenlerRef.current = new Set(JSON.parse(localStorage.getItem("dr_silinenler_"+tarih)||"[]")); } catch { drSilinenlerRef.current = new Set(); }
  }, [tarih]);
  useEffect(() => {
    if ((aktifOda === "dr" || aktifOda === "tumu") && !drSenkronRef.current) drOtomatikSenkron();
  }, [aktifOda, tarih, drOtomatikSenkron]);
  // Clinic2026 Realtime — gün içi yeni randevular otomatik düşsün
  useEffect(() => {
    let ws = null, hb = null, yenidenTimer = null, kapandi = false, ref = 1, deneme = 0;
    const topic = "realtime:dr_randevular_bekleyen";
    function gonder(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ ...m, ref: String(ref++) })); }
    function baglan() {
      try { ws = new WebSocket(`${DR_URL.replace("https", "wss")}/realtime/v1/websocket?apikey=${DR_KEY}&vsn=1.0.0`); }
      catch { planla(); return; }
      ws.onopen = () => {
        gonder({ topic, event: "phx_join", payload: { config: { broadcast: { self: false }, presence: { key: "" },
          postgres_changes: [{ event: "*", schema: "public", table: "dr_randevular" }] }, access_token: DR_KEY }});
        hb = setInterval(() => gonder({ topic: "phoenix", event: "heartbeat", payload: {} }), 25000);
      };
      ws.onmessage = ev => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.topic !== topic) return;
        if (m.event === "postgres_changes") {
          const d = m.payload?.data;
          const evType = d?.type; // INSERT, UPDATE, DELETE
          // DELETE veya iptal → ilgili kaydı hasta_gelis'ten kaldır
          if (evType === "DELETE" && d?.old_record?.id) {
            const silinenDrId = d.old_record.id;
            const hedef = gelislerRef.current.find(g => g.dr_randevu_id === silinenDrId);
            if (hedef) {
              sbDelete("hasta_gelis", hedef.id).catch(()=>{});
              setGelisler(g => g.filter(x => x.id !== hedef.id));
              showToast("🗑️ İptal edilen Dr randevusu kaldırıldı");
            }
            return;
          }
          if (evType === "UPDATE" && d?.record?.durum === "iptal" && d?.record?.id) {
            const iptalDrId = d.record.id;
            const hedef = gelislerRef.current.find(g => g.dr_randevu_id === iptalDrId);
            if (hedef) {
              sbDelete("hasta_gelis", hedef.id).catch(()=>{});
              setGelisler(g => g.filter(x => x.id !== hedef.id));
              showToast("🗑️ İptal edilen Dr randevusu kaldırıldı");
            }
            return;
          }
          // INSERT veya diğer UPDATE → senkron tetikle
          if (d?.record?.baslangic) {
            const recTarih = new Date(d.record.baslangic).toLocaleDateString("sv-SE", { timeZone: "Europe/Istanbul" });
            if (recTarih === tarih) { drSenkronRef.current = false; setTimeout(() => drOtomatikSenkron(), 500); }
          }
        }
        if ((m.event === "phx_reply" && m.payload?.status === "error") || m.event === "phx_close" || m.event === "phx_error") { try { ws.close(); } catch {} }
      };
      ws.onclose = () => { clearInterval(hb); if (!kapandi) planla(); };
      ws.onerror = () => { try { ws.close(); } catch {} };
    }
    function planla() { deneme++; yenidenTimer = setTimeout(baglan, Math.min(30000, 2000 * deneme)); }
    baglan();
    return () => { kapandi = true; clearInterval(hb); clearTimeout(yenidenTimer); try { ws && ws.close(); } catch {} };
  }, [tarih, drOtomatikSenkron]);

  // Saat göstergesi + gecikme renkleri için dakikada bir yeniden çiz
  useEffect(()=>{const t=setInterval(()=>setSaatSimdi(suanSaatTR()),20000);return()=>clearInterval(t);},[]);

  // ── Veri: hasta_gelis (seçili gün) ──
  const gelisleriYukle=useCallback(async()=>{
    try{
      const d=await sbGet("hasta_gelis",`tarih=eq.${tarih}`);
      setGelisler(d);
    }catch(e){showToast("Geliş listesi yüklenemedi: "+String(e.message).slice(0,120),"error");}
    finally{setYukleniyor(false);}
  },[tarih]);
  useEffect(()=>{setYukleniyor(true);gelisleriYukle();},[gelisleriYukle]);

  // ── Realtime (Supabase Phoenix websocket, kütüphanesiz) ──
  useEffect(()=>{
    let ws=null,hb=null,yenidenTimer=null,kapandi=false,ref=1,deneme=0;
    const topic=`realtime:hasta_gelis_${tarih}`;
    function gonder(m){if(ws&&ws.readyState===1)ws.send(JSON.stringify({...m,ref:String(ref++)}));}
    function baglan(){
      try{
        ws=new WebSocket(`${SB_URL.replace("https","wss")}/realtime/v1/websocket?apikey=${SB_KEY}&vsn=1.0.0`);
      }catch{planla();return;}
      ws.onopen=()=>{
        gonder({topic,event:"phx_join",payload:{config:{broadcast:{self:false},presence:{key:""},postgres_changes:[{event:"*",schema:"public",table:"hasta_gelis",filter:`tarih=eq.${tarih}`}]},access_token:CURRENT_TOKEN||SB_KEY}});
        let say=0;
        hb=setInterval(()=>{
          gonder({topic:"phoenix",event:"heartbeat",payload:{}});
          // 45 dk'da bir yenilenen oturum anahtarını açık kanala da ilet (5 dk'da bir), yoksa kanal 1 saat sonra düşer
          if(++say%12===0&&CURRENT_TOKEN)gonder({topic,event:"access_token",payload:{access_token:CURRENT_TOKEN}});
        },25000);
      };
      ws.onmessage=ev=>{
        let m;try{m=JSON.parse(ev.data);}catch{return;}
        if(m.topic!==topic)return;
        if(m.event==="phx_reply"&&m.payload?.status==="ok"&&m.payload?.response?.postgres_changes){setCanli(true);deneme=0;gelisleriYukle();}
        // Kanal hata verir/kapanırsa bağlantıyı kapat → otomatik yeniden bağlanır (güncel token ile)
        if((m.event==="phx_reply"&&m.payload?.status==="error")||(m.event==="system"&&m.payload?.status==="error")||m.event==="phx_close"||m.event==="phx_error"){setCanli(false);try{ws.close();}catch{}}
        if(m.event==="postgres_changes"){
          const d=m.payload?.data;if(!d)return;
          if(d.type==="DELETE"){const id=d.old_record?.id;setGelisler(g=>g.filter(x=>x.id!==id));}
          else if(d.record){const rec=d.record;setGelisler(g=>{const var_=g.some(x=>x.id===rec.id);return var_?g.map(x=>x.id===rec.id?rec:x):[...g,rec];});}
        }
      };
      ws.onclose=()=>{setCanli(false);clearInterval(hb);if(!kapandi)planla();};
      ws.onerror=()=>{try{ws.close();}catch{}};
    }
    function planla(){deneme++;yenidenTimer=setTimeout(baglan,Math.min(30000,2000*deneme));}
    baglan();
    return()=>{kapandi=true;clearInterval(hb);clearTimeout(yenidenTimer);try{ws&&ws.close();}catch{}};
  },[tarih,gelisleriYukle]);

  // Yedek: realtime bağlı değilken 20 sn'de bir sadece bu küçük tabloyu tazele
  useEffect(()=>{
    if(canli)return;
    const t=setInterval(()=>{if(document.visibilityState==="visible")gelisleriYukle();},20000);
    return()=>clearInterval(t);
  },[canli,gelisleriYukle]);

  // ── Listeler ──
  const gelisByRandevu={};gelisler.forEach(g=>{if(g.randevu_id)gelisByRandevu[g.randevu_id]=g;});
  // Randevu dışı satırlar (Dr İşlem kayıtları + randevusuz gelen hastalar) hasta_gelis tablosundan gelir
  // Randevu dışı satırlar (Dr İşlem kayıtları + randevusuz gelen hastalar) hasta_gelis tablosundan gelir
  const gelisSatiri=g=>({key:"d"+g.id,oda:g.oda,dr_randevu_id:g.dr_randevu_id||null,randevuId:null,gelisId:g.id,saat:g.saat,sure:g.sure||0,hasta:g.hasta,tel:g.tel||"",islem:[g.islem,g.sure?g.sure+" dk":""].filter(Boolean).join(" · "),notlar:g.notlar||"",randevuDurum:null,
    geldi:!!g.geldi,gelisSaati:g.gelis_saati||"",alinmaSaati:g.alinma_saati||"",iptalSaati:g.iptal_saati||"",kaydeden:g.kaydeden||"",
    uyusmaSaati:g.uyusma_saati||"",uyusmaHedef:g.uyusma_saati?(g.uyusma_hedef||0):(g.oda==="dr"?(bhKremKurali(g.islem)?.sure||0):0),
    randevusuz:g.kaynak==="randevusuz"});
  function randevuSatirlari(oda){
    return randevular.filter(r=>r.oda===oda&&r.tarih===tarih)
      .map(r=>{const g=gelisByRandevu[r.id];return {key:"r"+r.id,oda,randevuId:r.id,gelisId:g?.id,saat:r.saat,sure:r.sure||0,tel:r.tel||"",hasta:r.hasta,islem:(r.bolgeler||[]).join(", "),notlar:r.notlar||"",randevuDurum:r.durum,geldi:!!g?.geldi,gelisSaati:g?.gelis_saati||"",alinmaSaati:g?.alinma_saati||"",iptalSaati:g?.iptal_saati||"",kaydeden:g?.kaydeden||""};})
      .concat(gelisler.filter(g=>g.oda===oda&&!g.randevu_id&&g.id>0).map(gelisSatiri));
  }
  const [siralama,setSiralama]=useState(()=>{try{return window.localStorage.getItem("kl_bh_sira")||"randevu";}catch{return "randevu";}});
  function siralaDegistir(v){setSiralama(v);try{window.localStorage.setItem("kl_bh_sira",v);}catch{}}
  // Geliş sırası: kağıt listedeki gibi — gelenler geliş saatine göre üstte, gelmeyenler randevu saatine göre altta
  const sirala=L=>[...L].sort((a,b)=>{
    if(siralama==="gelis"){
      if(a.geldi!==b.geldi)return a.geldi?-1:1;
      if(a.geldi&&b.geldi)return timeToMin(a.gelisSaati||a.saat)-timeToMin(b.gelisSaati||b.saat);
    }
    return timeToMin(a.saat)-timeToMin(b.saat);
  });
  const listeler={alex:sirala(randevuSatirlari("alex")),soprano:sirala(randevuSatirlari("soprano")),dr:sirala(gelisler.filter(g=>g.oda==="dr").map(gelisSatiri))};
  listeler.tumu=sirala([...listeler.alex,...listeler.soprano,...listeler.dr]);
  const satirlar=listeler[aktifOda]||[];
  const bugunMu=tarih===today();
  const simdiDk=timeToMin(saatSimdi);

  // ── Krem / uyuşma (sadece Dr İşlem) ──
  // Kremi süren "Krem sürüldü"ye basar → krem saati + ⏳ sayaç. Sayaç "Alındı"ya basılana kadar sayar.
  function kremDurum(s){
    if(!s.uyusmaSaati)return null;
    const bitis=s.alinmaSaati?timeToMin(s.alinmaSaati):(bugunMu?simdiDk:null);
    const gecen=bitis===null?null:Math.max(0,bitis-timeToMin(s.uyusmaSaati));
    return {saat:s.uyusmaSaati,hedef:s.uyusmaHedef||0,gecen,durdu:!!s.alinmaSaati,hazir:!!s.uyusmaHedef&&gecen!==null&&gecen>=s.uyusmaHedef};
  }
  // Krem tuşu sadece krem listesindeki işlemlerde (uyusmaHedef>0) ve gelmiş hastada çıkar
  const kremUygun=s=>s.oda==="dr"&&(!!s.uyusmaSaati||s.uyusmaHedef>0);
  const kremTusuGorunur=s=>kremUygun(s)&&drDuzenleyebilir&&s.geldi&&!s.uyusmaSaati&&!s.iptalSaati&&s.gelisId>0;
  const sayacMetni=k=>k.durdu?`⏹ ${k.gecen} dk`:k.gecen===null?"⏳":`⏳ ${k.gecen}${k.hedef?"/"+k.hedef:""} dk`;
  async function kremIsaretle(s,sur){
    if(!drDuzenleyebilir||!s.gelisId||s.gelisId<0||islemde)return;
    if(!sur&&!window.confirm(`${s.hasta} için krem kaydı silinsin mi?`))return;
    setIslemde(s.key);
    const saat=suanSaatTR();
    const deg=sur?{uyusma_saati:saat,uyusma_hedef:s.uyusmaHedef||null}:{uyusma_saati:null,uyusma_hedef:null,alinma_saati:null};
    if(await gelisYaz(s,deg)&&sur)showToast(`💧 ${s.hasta} — krem ${saat}`);
    setIslemde(null);
  }
  function KremGosterge({s}){
    const k=kremDurum(s);
    if(!k){
      if(kremTusuGorunur(s))return <button onClick={e=>{e.stopPropagation();kremIsaretle(s,true);}} disabled={islemde===s.key}
        style={{...btnPrimary,background:"#0d9488",padding:"6px 12px",fontSize:13*fs,fontWeight:700,whiteSpace:"nowrap"}}>💧 Krem sürüldü</button>;
      return <span style={{color:"#bbb"}}>—</span>;
    }
    const yuzde=k.hedef&&k.gecen!==null?Math.min(100,Math.round(k.gecen/k.hedef*100)):0;
    if(k.durdu)return <span style={{fontWeight:700,color:"#4b5563",whiteSpace:"nowrap"}}>{k.saat} · {sayacMetni(k)}</span>;
    return(
      <div style={{display:"flex",alignItems:"center",gap:6}}>
        <div>
          {k.hazir
            ?<span style={{fontSize:13*fs,fontWeight:800,color:"#fff",background:"#0d9488",padding:"3px 10px",borderRadius:20,whiteSpace:"nowrap"}}>{k.saat} · {sayacMetni(k)}</span>
            :<span style={{fontSize:14*fs,fontWeight:800,color:"#0f766e",whiteSpace:"nowrap"}}>{k.saat} · {sayacMetni(k)}</span>}
          {!k.hazir&&k.hedef>0&&<div style={{height:4,width:120,background:"#ccfbf1",borderRadius:4,overflow:"hidden",marginTop:3}}><div style={{width:yuzde+"%",height:"100%",background:"#14b8a6"}}/></div>}
        </div>
        {!tamEkran&&drDuzenleyebilir&&<button onClick={()=>kremIsaretle(s,false)} title="Krem kaydını sil" style={{background:"none",border:"none",color:"#bbb",cursor:"pointer",fontSize:12,padding:0}}>✕</button>}
      </div>
    );
  }

  // Bekleme: hastanın bizim yüzümüzden beklediği süre = alınma − (randevu saati ile geliş saatinin geç olanı)
  // (erken gelen hastada randevu saatinden, geç gelen hastada geliş saatinden sayılır)
  function beklemeDk(s){
    if(!s.alinmaSaati)return 0;
    const bas=Math.max(s.randevusuz?0:timeToMin(s.saat),s.gelisSaati?timeToMin(s.gelisSaati):0);
    return Math.max(0,timeToMin(s.alinmaSaati)-bas);
  }
  // Canlı bekleme: gelmiş ama henüz alınmamış hasta şu ana kadar kaç dk bekledi (aynı kural: randevu/geliş hangisi geçse)
  // Bekleme kademeleri: 15 dk+ turuncu · 30 dk'yı geçince kırmızı · 45 dk'yı geçince kırmızı + yanıp sönen ❗
  const beklemeSeviye=dk=>dk>45?3:dk>30?2:dk>=15?1:0;
  const BEKLEME_RENK=["#4b5563","#c2410c","#dc2626","#dc2626"];
  const BeklemeSatiri=({dk,boyut=13,canli=true})=>{
    const sv=beklemeSeviye(dk);
    return <div style={{fontSize:boyut,fontWeight:sv>=2?800:sv===1?700:600,color:BEKLEME_RENK[sv],marginTop:2,whiteSpace:"nowrap"}}>
      {sv===3&&<span style={{display:"inline-block",marginRight:4,animation:canli?"bhYanip 1s steps(2,start) infinite":"none"}}>❗</span>}⏱ Bekleme süresi: {beklemeYazi(dk)}
    </div>;
  };
  function canliBeklemeDk(s){
    if(!bugunMu||!s.geldi||s.alinmaSaati||s.iptalSaati||!s.gelisSaati)return null;
    const bas=Math.max(s.randevusuz?0:timeToMin(s.saat),timeToMin(s.gelisSaati));
    return Math.max(0,simdiDk-bas);
  }
  const beklemeYazi=dk=>dk>=60?`${Math.floor(dk/60)} sa ${dk%60} dk`:`${dk} dk`;
  // Durumlar: (boş) → Geldi / Gecikti / Gelmedi / İptal → Alındı
  function satirDurumu(s){
    if(s.iptalSaati)return {etiket:"İptal",metin:`İptal · ${s.iptalSaati}`,renk:"#991b1b",bg:"#fee2e2",satirBg:"#fef2f2"};
    if(s.randevuDurum==="Gelmedi")return {etiket:"Gelmedi",metin:"Gelmedi",renk:"#991b1b",bg:"#fee2e2",satirBg:"#fafafa"};
    if(s.alinmaSaati){const b=beklemeDk(s);return {etiket:"Alındı",metin:`${beklemeSeviye(b)===3?"❗ ":""}Alındı ${s.alinmaSaati}${b>0?` · ${b} dk bekledi`:""}`,renk:beklemeSeviye(b)>=2?"#fff":beklemeSeviye(b)===1?"#7c2d12":"#1f2937",bg:beklemeSeviye(b)>=2?"#dc2626":beklemeSeviye(b)===1?"#fdba74":"#9ca3af",satirBg:"#d1d5db"};}
    if(s.geldi)return {etiket:"Geldi",metin:"Geldi",renk:"#166534",bg:"#bbf7d0",satirBg:kremDurum(s)?.hazir?"#ccfbf1":"#dcfce7"};
    const g=simdiDk-timeToMin(s.saat);
    if(bugunMu&&g>10)return {etiket:"Gecikti",metin:`Gecikti ${g>=60?Math.floor(g/60)+" sa "+(g%60?g%60+" dk":""):g+" dk"}`.trim(),renk:"#713f12",bg:"#facc15",satirBg:"#fef08a"};
    return {etiket:"",metin:"",renk:"#555",bg:"transparent",satirBg:eksikMetni(s)?"#ffedd5":"#fff"};
  }

  // ── İşlemler ──
  async function geldiIsaretle(s,geldi){
    if(!gelisIsaretleyebilir||islemde)return;
    if(!geldi&&!window.confirm(`${s.hasta} için "Geldi" kaydı geri alınsın mı?`))return;
    setIslemde(s.key);
    const saat=suanSaatTR();
    const kaydeden=login||ROLLER[aktifRol];
    // İyimser güncelleme — satır hemen yeşile döner
    const onceki=gelisler;
    try{
      if(s.gelisId){
        setGelisler(g=>g.map(x=>x.id===s.gelisId?{...x,geldi,gelis_saati:geldi?saat:null,kaydeden}:x));
        await sbUpdate("hasta_gelis",s.gelisId,{geldi,gelis_saati:geldi?saat:null,kaydeden,guncelleme:new Date().toISOString()});
      }else{
        const gecici={id:-Date.now(),tarih,oda:s.oda,randevu_id:s.randevuId,saat:s.saat,hasta:s.hasta,islem:s.islem,geldi,gelis_saati:geldi?saat:null,kaydeden,kaynak:"randevu"};
        setGelisler(g=>[...g,gecici]);
        const r=await fetch(`${SB_URL}/rest/v1/hasta_gelis?on_conflict=randevu_id`,{method:"POST",headers:{...HDR(),"Prefer":"return=representation,resolution=merge-duplicates"},
          body:JSON.stringify({tarih,oda:s.oda,randevu_id:s.randevuId,saat:s.saat,hasta:s.hasta,islem:s.islem,geldi,gelis_saati:geldi?saat:null,kaydeden,kaynak:"randevu",guncelleme:new Date().toISOString()})});
        if(!r.ok)throw new Error(await r.text());
        const [kayit]=await r.json();
        setGelisler(g=>{const temiz=g.filter(x=>x.id!==gecici.id&&x.id!==kayit.id);return [...temiz,kayit];});
      }
      if(geldi)showToast(`✅ ${s.hasta} geldi — ${saat}`);
    }catch(e){
      setGelisler(onceki);
      showToast("Kaydedilemedi: "+String(e.message).slice(0,140),"error");
    }finally{setIslemde(null);}
  }

  // hasta_gelis'e yaz: satır varsa güncelle, randevu satırı ise yoksa oluştur (iyimser)
  async function gelisYaz(s,deg){
    const onceki=gelisler;
    try{
      if(s.gelisId>0){
        setGelisler(g=>g.map(x=>x.id===s.gelisId?{...x,...deg}:x));
        await sbUpdate("hasta_gelis",s.gelisId,{...deg,guncelleme:new Date().toISOString()});
      }else if(s.randevuId){
        const govde={tarih,oda:s.oda,randevu_id:s.randevuId,saat:s.saat,hasta:s.hasta,islem:s.islem,kaynak:"randevu",...deg};
        const gecici={id:-Date.now(),...govde};
        setGelisler(g=>[...g,gecici]);
        const r=await fetch(`${SB_URL}/rest/v1/hasta_gelis?on_conflict=randevu_id`,{method:"POST",headers:{...HDR(),"Prefer":"return=representation,resolution=merge-duplicates"},body:JSON.stringify({...govde,guncelleme:new Date().toISOString()})});
        if(!r.ok)throw new Error(await r.text());
        const [kayit]=await r.json();
        setGelisler(g=>[...g.filter(x=>x.id!==gecici.id&&x.id!==kayit.id),kayit]);
      }
      return true;
    }catch(e){setGelisler(onceki);showToast("Kaydedilemedi: "+String(e.message).slice(0,140),"error");return false;}
  }
  // "Alındı" — hasta işleme alındı (tüm odalar). Bekleme süresi hesaplanır; kremli hastada kum saati durur.
  async function alindiIsaretle(s,alindi){
    if(!drDuzenleyebilir||islemde)return;
    if(!alindi&&!window.confirm(`${s.hasta} için "Alındı" kaydı geri alınsın mı?`))return;
    setIslemde(s.key);
    const saat=suanSaatTR();
    const deg={alinma_saati:alindi?saat:null};
    if(await gelisYaz(s,deg)&&alindi)showToast(`▶ ${s.hasta} alındı — ${saat}`);
    setIslemde(null);
  }
  // Gün içi iptal — hasta aradı, gelmeyecek. Sadece bu ekranı etkiler, takvimdeki randevuya dokunmaz.
  async function iptalIsaretle(s,iptal){
    if(!gelisIsaretleyebilir||islemde)return;
    if(!window.confirm(iptal?`Emin misiniz?\n\n${s.hasta} (${s.saat}) randevusunu İPTAL etti olarak işaretlenecek.`:`${s.hasta} için iptal kaydı geri alınsın mı?`))return;
    setIslemde(s.key);
    const saat=suanSaatTR();
    if(await gelisYaz(s,{iptal_saati:iptal?saat:null,...(iptal?{kaydeden:login||ROLLER[aktifRol]}:{})})&&iptal)showToast(`✕ ${s.hasta} — iptal (${saat})`);
    setIslemde(null);
  }
  const [randevusuz,setRandevusuz]=useState({acik:false,hasta:"",islem:""});
  async function randevusuzEkle(e){
    e.preventDefault();
    const hasta=randevusuz.hasta.trim().replace(/\s+/g," ");
    if(!hasta){showToast("Hasta adı gerekli","error");return;}
    setEkleniyor(true);
    try{
      const saat=suanSaatTR();
      const [k]=await sbInsert("hasta_gelis",[{tarih,oda:aktifOda,saat,hasta:aktifOda==="dr"?hasta:hasta.toLocaleUpperCase("tr"),islem:randevusuz.islem.trim(),geldi:true,gelis_saati:saat,kaydeden:login||ROLLER[aktifRol],kaynak:"randevusuz"}]);
      setGelisler(g=>g.some(x=>x.id===k.id)?g:[...g,k]);
      showToast(`${hasta} eklendi (randevusuz, geldi ${saat})`);
      setRandevusuz({acik:false,hasta:"",islem:""});
    }catch(err){showToast("Eklenemedi: "+String(err.message).slice(0,140),"error");}
    finally{setEkleniyor(false);}
  }

  // Seçili günün tüm Dr İşlem listesini sil (yanlış/eski PDF yüklendiğinde baştan yüklemek için)
  async function drListeSil(){
    if(!gelisIsaretleyebilir&&aktifRol!=="personel")return;
    const L=gelisler.filter(g=>g.oda==="dr"&&g.tarih===tarih&&g.id>0);
    if(!L.length){showToast("Silinecek Dr İşlem kaydı yok","error");return;}
    const islenmis=L.filter(g=>g.geldi||g.uyusma_saati||g.iptal_saati).length;
    if(!window.confirm(`${formatDate(tarih)} — Dr İşlem listesindeki ${L.length} hastanın TAMAMI silinsin mi?`))return;
    if(islenmis&&!window.confirm(`Dikkat: ${islenmis} hastada Geldi / krem / iptal kaydı var, bunlar da silinecek. Emin misiniz?`))return;
    try{
      const r=await fetch(`${SB_URL}/rest/v1/hasta_gelis?oda=eq.dr&tarih=eq.${tarih}`,{method:"DELETE",headers:{...HDR(),"Prefer":"return=minimal"}});
      if(!r.ok)throw new Error(await r.text());
      // Silinen clinic2026 randevularını engel listesine ekle
      L.forEach(g=>{if(g.dr_randevu_id)drSilinenlerRef.current.add(g.dr_randevu_id);});
      try{localStorage.setItem("dr_silinenler_"+tarih,JSON.stringify([...drSilinenlerRef.current]));}catch{}
      setGelisler(g=>g.filter(x=>!(x.oda==="dr"&&x.tarih===tarih)));
      showToast(`Dr İşlem listesi temizlendi (${L.length} kayıt)`);
    }catch(e){showToast("Silinemedi: "+String(e.message).slice(0,140),"error");}
  }

  async function drSil(s){
    if(!drDuzenleyebilir||!s.gelisId)return;
    if(!window.confirm(`${s.saat} ${s.hasta} listeden silinsin mi?`))return;
    try{
      await sbDelete("hasta_gelis",s.gelisId);
      setGelisler(g=>g.filter(x=>x.id!==s.gelisId));
      // clinic2026 randevusuysa, tekrar eklenmesini engelle
      const silinen=gelisler.find(x=>x.id===s.gelisId);
      if(silinen?.dr_randevu_id){
        drSilinenlerRef.current.add(silinen.dr_randevu_id);
        try{localStorage.setItem("dr_silinenler_"+tarih,JSON.stringify([...drSilinenlerRef.current]));}catch{}
      }
    }
    catch(e){showToast("Silinemedi: "+String(e.message).slice(0,120),"error");}
  }

  async function drKaydet(kayitlar){
    // Aynı gün + saat + hasta zaten varsa atla
    const mevcut=new Set(gelisler.filter(g=>g.oda==="dr").map(g=>`${g.tarih}|${g.saat}|${bhNormalize(g.hasta)}`));
    const yeni=kayitlar.filter(k=>!mevcut.has(`${k.tarih}|${k.saat}|${bhNormalize(k.hasta)}`));
    if(yeni.length===0){showToast("Bu saatte bu hasta zaten listede.","error");return 0;}
    const kaydeden=login||ROLLER[aktifRol];
    const eklenen=await sbInsert("hasta_gelis",yeni.map(k=>({...k,oda:"dr",geldi:false,kaynak:"manuel",kaydeden})));
    setGelisler(g=>[...g,...eklenen.filter(e=>e.tarih===tarih&&!g.some(x=>x.id===e.id))]);
    return eklenen.length;
  }

  async function manuelEkle(e){
    e.preventDefault();
    const saat=bhSaatDuzelt(manuel.saat);
    const hasta=manuel.hasta.trim().replace(/\s+/g," ");
    if(!saat||!hasta){showToast("Saat ve hasta adı gerekli","error");return;}
    setEkleniyor(true);
    try{
      const n=await drKaydet([{tarih,saat,hasta:hasta.toLocaleUpperCase("tr"),islem:manuel.islem.trim(),notlar:manuel.notlar.trim(),sure:manuel.sure?Number(manuel.sure):null}]);
      if(n){showToast(`${saat} ${hasta.toLocaleUpperCase("tr")} eklendi`);setManuel({saat:"",hasta:"",islem:"",notlar:"",sure:""});setTimeout(()=>saatInputRef.current?.focus(),0);}
    }catch(err){showToast("Eklenemedi: "+String(err.message).slice(0,120),"error");}
    finally{setEkleniyor(false);}
  }

  // ── DoktorTakvimi Excel içe aktarma ──
  async function excelSec(e){
    const f=e.target.files?.[0];e.target.value="";
    if(!f)return;
    const pdfMi=/\.pdf$/i.test(f.name)||f.type==="application/pdf";
    if(!pdfMi&&typeof DecompressionStream==="undefined"){showToast("Bu tarayıcı Excel dosyasını açamıyor. Chrome'u güncelleyin.","error");return;}
    try{
      if(pdfMi)showToast("PDF okunuyor…");
      const kayitlar=pdfMi?await bhDoktorTakvimiPdfOku(f):bhDoktorTakvimiOku(await bhXlsxSatirlar(f));
      if(!kayitlar.length){showToast("Dosyada randevu bulunamadı","error");return;}
      const tarihler=[...new Set(kayitlar.map(k=>k.tarih).filter(Boolean))];
      const mevcutlar=tarihler.length?await sbGet("hasta_gelis",`oda=eq.dr&tarih=in.(${tarihler.join(",")})&select=id,tarih,hasta`):[];
      const mevcutSet=new Set(mevcutlar.map(m=>m.tarih+"|"+bhNormalize(m.hasta)));
      setExcelOnizleme({dosya:f.name,saatli:kayitlar.some(k=>k.saat),satirlar:kayitlar.map((k,i)=>{
        const iptal=/iptal|gelmedi|ertelen/.test(bhNormalize(k.durum));
        const mevcut=mevcutSet.has(k.tarih+"|"+bhNormalize(k.hasta));
        return {...k,id:i,iptal,mevcut,sec:!iptal&&!mevcut&&!!k.tarih};
      })});
    }catch(err){showToast("Dosya okunamadı: "+String(err.message).slice(0,160),"error");}
  }
  function excelSatirGuncelle(id,alan,deger){
    setExcelOnizleme(o=>({...o,satirlar:o.satirlar.map(s=>s.id===id?{...s,[alan]:deger}:s)}));
  }
  async function excelKaydet(){
    const secili=excelOnizleme.satirlar.filter(s=>s.sec);
    if(!secili.length){showToast("Eklenecek hasta seçilmedi","error");return;}
    const eksik=secili.filter(s=>!bhSaatDuzelt(s.saat));
    if(eksik.length){showToast(`${eksik.length} hastanın saati girilmedi: ${eksik.slice(0,3).map(s=>s.hasta).join(", ")}${eksik.length>3?"…":""}`,"error");return;}
    setEkleniyor(true);
    try{
      const kaydeden=login||ROLLER[aktifRol];
      const eklenen=await sbInsert("hasta_gelis",secili.map(s=>({tarih:s.tarih,saat:bhSaatDuzelt(s.saat),hasta:s.hasta.trim().replace(/\s+/g," "),islem:s.islem.trim(),notlar:(s.notlar||"").trim(),tel:s.tel||null,sure:s.sure?Number(s.sure):null,oda:"dr",geldi:false,kaynak:"doktortakvimi",kaydeden})));
      setGelisler(g=>[...g,...eklenen.filter(x=>x.tarih===tarih&&!g.some(y=>y.id===x.id))]);
      const t=secili[0].tarih;if(t!==tarih)setTarih(t);
      showToast(`${eklenen.length} Dr randevusu eklendi`);
      setExcelOnizleme(null);
    }catch(err){showToast("Kaydedilemedi: "+String(err.message).slice(0,160),"error");}
    finally{setEkleniyor(false);}
  }

  // ── Yazdırılabilir liste (ilk günler kağıtla çift kontrol için) ──
  function listeYazdir(tip){
    const esc=v=>String(v??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
    const bolumler=tip==="dr"?[["Dr İşlem",listeler.dr,"İşlem"]]:[["Alex Lazer",listeler.alex,"Bölge"],["Soprano / Cilt / Forma",listeler.soprano,"Bölge / İşlem"]];
    const tablo=([baslik,L,kolon])=>`<h2>${esc(baslik)} <span>(${L.length} hasta)</span></h2>`+(L.length===0?`<p class="bos">Randevu yok</p>`:
      `<table><thead><tr><th class="c">Geldi</th><th>Saat</th><th>Hasta</th>${tip==="dr"?"<th>Telefon</th>":""}<th>${kolon}</th><th>Geliş saati</th>${tip==="dr"?"<th>Krem saati</th>":""}<th>Alındı</th><th>Not</th></tr></thead><tbody>`+
      L.map(r=>{const gm=r.randevuDurum==="Gelmedi"||!!r.iptalSaati;return `<tr class="${gm?"gm":""}"><td class="c"><span class="kutu">${r.geldi?"✓":""}</span></td><td class="saat">${esc(r.saat)}</td><td class="ad">${esc(r.hasta)}${r.randevusuz?' <i>(Randevusuz)</i>':""}${r.randevuDurum==="Rütuş"?' <i>(Rütuş)</i>':""}${r.iptalSaati?' <i>(İptal)</i>':r.randevuDurum==="Gelmedi"?' <i>(Gelmedi)</i>':""}</td>${tip==="dr"?`<td class="tel">${esc(r.tel)}</td>`:""}<td>${esc(r.islem)}</td><td class="yaz">${esc(r.gelisSaati)}</td>${tip==="dr"?`<td class="yaz">${esc(r.uyusmaSaati)}</td>`:""}<td class="yaz">${esc(r.alinmaSaati)}</td><td class="yaz not">${esc(r.notlar)}</td></tr>`;}).join("")+
      `</tbody></table>`);
    const html=`<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>${tip==="dr"?"Dr İşlem":"Alex-Soprano"} ${esc(tarih)}</title><style>
      @page{size:A4;margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#000;margin:0}
      h1{font-size:17px;margin:0 0 2px}.alt{font-size:11px;color:#555;margin-bottom:10px}
      h2{font-size:15px;margin:16px 0 6px;border-bottom:2px solid #000;padding-bottom:3px}h2 span{font-weight:normal;font-size:12px}
      table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #444;padding:6px 5px;text-align:left;vertical-align:middle}
      th{background:#eee;font-size:11px}tr{page-break-inside:avoid}td.c,th.c{width:38px;text-align:center}
      .kutu{display:inline-block;width:16px;height:16px;border:1.5px solid #000;line-height:16px;font-weight:bold}
      .saat{width:42px;font-weight:bold}.ad{font-weight:bold}.tel{width:90px;font-size:11px}.yaz{width:62px}.not{width:22%}
      tr.gm td{color:#888}.bos{color:#777;font-style:italic}
    </style></head><body><h1>${tip==="dr"?"Dr İşlem Hasta Listesi":"Alex / Soprano Hasta Listesi"}</h1>
      <div class="alt">${esc(formatDate(tarih))} · Yazdırma: ${esc(suanSaatTR())}</div>${bolumler.map(tablo).join("")}
      <script>window.onload=function(){setTimeout(function(){window.print();},300);}<\/script></body></html>`;
    const w=window.open("","_blank");
    if(!w){showToast("Yazdırma penceresi açılamadı. Tarayıcının açılır pencere engelini kaldırın.","error");return;}
    w.document.open();w.document.write(html);w.document.close();
  }

  // ── Tam ekran ──
  async function tamEkranAc(){
    setTamEkran(true);
    try{await document.documentElement.requestFullscreen?.();}catch{}
  }
  async function tamEkranKapat(){
    setTamEkran(false);
    try{if(document.fullscreenElement)await document.exitFullscreen();}catch{}
  }
  useEffect(()=>{
    const fn=()=>{if(!document.fullscreenElement)setTamEkran(false);};
    document.addEventListener("fullscreenchange",fn);
    return()=>document.removeEventListener("fullscreenchange",fn);
  },[]);

  // ── Görünüm ──


  // ── MOBİL KART GÖRÜNÜMÜ ──
  if(mobil&&!tamEkran){
    const MOBIL_ODALAR=[["dr","🩺 DR"],["alex","🟢 ALEX"],["soprano","🟣 SOPRANO"],["tumu","📋 TÜMÜ"]];
    const SERIT={"Geldi":"#16a34a","Gecikti":"#ca8a04","Gelmedi":"#dc2626","İptal":"#991b1b","Alındı":"#4b5563","":"#d4d4d0"};
    // Sıradaki: süresi dolmuş kremli hasta (Dr) → gelip bekleyen → saati gelmemiş ilk randevu
    const bekleyenler=satirlar.filter(s=>!s.iptalSaati&&s.randevuDurum!=="Gelmedi"&&!s.alinmaSaati);
    const siradaki=!bugunMu?null:(
      bekleyenler.filter(s=>kremDurum(s)?.hazir).sort((a,b)=>timeToMin(a.uyusmaSaati)-timeToMin(b.uyusmaSaati))[0]
      ||[...bekleyenler].filter(s=>s.geldi).sort((a,b)=>timeToMin(a.saat)-timeToMin(b.saat))[0]
      ||bekleyenler.find(s=>!s.geldi&&timeToMin(s.saat)+10>=simdiDk));
    const Kutu=({l,v,c="#1a1a2e",buyuk})=>(
      <div style={{background:"rgba(0,0,0,0.035)",borderRadius:8,padding:"5px 6px",textAlign:"center"}}>
        <div style={{fontSize:10,fontWeight:700,color:"#888",letterSpacing:0.5}}>{l}</div>
        <div style={{fontSize:buyuk?20:17,fontWeight:700,color:c,fontVariantNumeric:"tabular-nums"}}>{v}</div>
      </div>);
    const Kart=({s,buyuk})=>{
      const d=satirDurumu(s),acik=acikKart===s.key,drKart=kremUygun(s),kd=drKart?kremDurum(s):null;
      const iptal=!!s.iptalSaati,soluk=iptal||s.randevuDurum==="Gelmedi";
      const serit=kd&&!kd.durdu?"#0d9488":SERIT[d.etiket];
      const bg=iptal?"#fef2f2":s.alinmaSaati?"#d1d5db":s.geldi?"#f0fdf4":d.etiket==="Gecikti"?"#fef9c3":eksikMetni(s)?"#ffedd5":"#fff";
      const geldiTusu=gelisIsaretleyebilir&&!s.geldi&&!soluk;
      const alindiTusu=s.geldi&&!s.alinmaSaati&&!iptal&&drDuzenleyebilir;
      return(
        <div onClick={()=>setAcikKart(acik?null:s.key)} title={eksikMetni(s)?"Eksik bilgi: "+eksikMetni(s):undefined} style={{display:"flex",background:bg,borderRadius:12,border:"1px solid #e8e6e0",overflow:"hidden",marginBottom:8,opacity:soluk?0.65:1,cursor:"pointer"}}>
          <div style={{width:s.geldi||kd?8:5,background:serit,flexShrink:0}}/>
          <div style={{flex:1,padding:buyuk?"14px 14px":"11px 12px",minWidth:0}}>
            <div style={{display:"flex",alignItems:"baseline",gap:8}}>
              {aktifOda==="tumu"&&<BhOdaRozet oda={s.oda}/>}
              <span style={{fontSize:buyuk?20:17,fontWeight:700,color:iptal?"#9f1239":"#1a1a2e",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:acik?"normal":"nowrap",textDecoration:iptal?"line-through":"none"}}>{s.hasta}</span>
              <VipRozet bilgi={vipOf(s)}/>
              {s.randevusuz&&<span style={{fontSize:10,fontWeight:700,color:"#7c3aed",background:"#ede9fe",padding:"1px 5px",borderRadius:4,flexShrink:0}}>Randevusuz</span>}
            </div>
            {eksikMetni(s)&&d.etiket===""&&<div style={{fontSize:12,color:"#c2410c",fontWeight:600,marginTop:2}}>⚠ Eksik: {eksikMetni(s)}</div>}
            <div style={{fontSize:14,color:"#555",marginTop:3}}>
              {s.randevuDurum==="Rütuş"&&<span style={{fontSize:11,fontWeight:700,color:"#a16207",background:"#fef3c7",padding:"1px 6px",borderRadius:4,marginRight:6}}>Rütuş</span>}
              {(s.islem||"—").split(/,\s*/).join(" · ")}
            </div>
            {/* Saat kutuları: Randevu | Geliş | (Dr) K. saati */}
            <div style={{display:"grid",gridTemplateColumns:drKart?"1fr 1fr 1fr":"1fr 1fr",gap:6,marginTop:8}}>
              <Kutu l="RANDEVU" v={s.randevusuz?"—":s.saat} buyuk={buyuk}/>
              <Kutu l="GELİŞ" v={s.gelisSaati||"—"} c={s.gelisSaati?"#166534":"#bbb"} buyuk={buyuk}/>
              {drKart&&(kd?(
                <div style={{background:kd.durdu?"#9ca3af":kd.hazir?"#0d9488":"#ccfbf1",color:kd.durdu?"#111827":kd.hazir?"#fff":"#0f766e",borderRadius:8,padding:"5px 6px",textAlign:"center"}}>
                  <div style={{fontSize:10,fontWeight:700,letterSpacing:0.5,opacity:0.85}}>K. SAATİ</div>
                  <div style={{fontSize:buyuk?20:17,fontWeight:700,fontVariantNumeric:"tabular-nums"}}>{kd.saat}</div>
                  <div style={{fontSize:13,fontWeight:800,fontVariantNumeric:"tabular-nums"}}>{sayacMetni(kd)}</div>
                  {!kd.durdu&&!kd.hazir&&kd.hedef>0&&kd.gecen!==null&&<div style={{height:3,background:"rgba(13,148,136,0.2)",borderRadius:3,marginTop:3,overflow:"hidden"}}><div style={{width:Math.min(100,Math.round(kd.gecen/kd.hedef*100))+"%",height:"100%",background:"#14b8a6"}}/></div>}
                </div>
              ):kremTusuGorunur(s)?(
                <button onClick={e=>{e.stopPropagation();kremIsaretle(s,true);}} disabled={islemde===s.key}
                  style={{background:"#0d9488",color:"#fff",border:"none",borderRadius:8,padding:"5px 4px",fontFamily:"inherit",cursor:"pointer",fontWeight:700,lineHeight:1.2}}>
                  <div style={{fontSize:10,letterSpacing:0.5,opacity:0.85}}>K. SAATİ</div><div style={{fontSize:14}}>💧 Krem<br/>sürüldü</div>
                </button>
              ):<Kutu l="K. SAATİ" v="—" c="#bbb" buyuk={buyuk}/>)}
            </div>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginTop:8,minHeight:d.metin||geldiTusu||alindiTusu?40:0}}>
              <span style={{fontSize:16,fontWeight:700,color:d.etiket==="Alındı"?BEKLEME_RENK[beklemeSeviye(beklemeDk(s))].replace("#4b5563","#1f2937"):d.renk}}>{d.etiket==="Geldi"?<>✓ GELDİ{canliBeklemeDk(s)!==null&&<BeklemeSatiri dk={canliBeklemeDk(s)}/>}</>:d.etiket==="Gecikti"?"🟡 "+d.metin:d.etiket==="İptal"?"✕ İptal etti · "+s.iptalSaati:d.etiket==="Gelmedi"?"✕ Gelmedi":d.etiket==="Alındı"?"▶ "+d.metin:""}</span>
              <span style={{display:"flex",gap:6,flexShrink:0}}>
                {geldiTusu&&<button onClick={e=>{e.stopPropagation();iptalIsaretle(s,true);}} disabled={islemde===s.key} style={{...btnSecondary,background:"#fff",color:"#b91c1c",border:"1.5px solid #fca5a5",padding:"9px 12px",fontSize:15,fontWeight:700,borderRadius:10}}>✕ İptal</button>}
                {geldiTusu&&<button onClick={e=>{e.stopPropagation();geldiIsaretle(s,true);}} disabled={islemde===s.key} style={{...btnPrimary,background:"#16a34a",padding:"10px 18px",fontSize:16,fontWeight:700,borderRadius:10}}>✓ GELDİ</button>}
                {alindiTusu&&<button onClick={e=>{e.stopPropagation();alindiIsaretle(s,true);}} disabled={islemde===s.key} style={{...btnPrimary,background:"#4b5563",padding:"10px 16px",fontSize:15,fontWeight:700,borderRadius:10}}>▶ ALINDI</button>}
              </span>
            </div>
            {acik&&(
              <div onClick={e=>e.stopPropagation()} style={{marginTop:10,paddingTop:10,borderTop:"1px dashed #e5e5e0",fontSize:13,color:"#555",display:"flex",flexDirection:"column",gap:6,alignItems:"flex-start"}}>
                {s.tel&&<a href={"tel:"+s.tel} style={{color:"#2563eb",textDecoration:"none"}}>📞 {s.tel}</a>}
                {s.notlar&&<div>📝 {s.notlar}</div>}
                {s.geldi&&s.kaydeden&&<div style={{color:"#999"}}>İşaretleyen: {s.kaydeden}</div>}
                {iptal&&gelisIsaretleyebilir&&<button onClick={()=>iptalIsaretle(s,false)} style={{...btnSecondary,padding:"6px 12px",fontSize:13,background:"#fff"}}>↩ İptali geri al</button>}
                {s.alinmaSaati&&drDuzenleyebilir&&<button onClick={()=>alindiIsaretle(s,false)} style={{...btnSecondary,padding:"6px 12px",fontSize:13,background:"#fff"}}>↩ "Alındı" kaydını geri al</button>}
                {kd&&!s.alinmaSaati&&drDuzenleyebilir&&<button onClick={()=>kremIsaretle(s,false)} style={{...btnSecondary,padding:"6px 12px",fontSize:13,background:"#fff"}}>↩ Krem kaydını sil</button>}
                {gelisIsaretleyebilir&&s.geldi&&!kd&&!s.alinmaSaati&&!s.randevusuz&&<button onClick={()=>geldiIsaretle(s,false)} style={{...btnSecondary,padding:"6px 12px",fontSize:13,background:"#fff"}}>↩ Geldi kaydını geri al</button>}
              </div>
            )}
          </div>
        </div>
      );
    };
    return(
      <div style={{margin:"-0.5rem -0.75rem"}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:10}}>
          <div>
            <div style={{fontSize:13,fontWeight:800,letterSpacing:0.5,color:"#1a1a2e"}}>BEKLEYEN HASTALAR — {bugunMu?"BUGÜN":formatDate(tarih).toLocaleUpperCase("tr")}</div>
            <div style={{fontSize:11,color:canli?"#16a34a":"#b45309",display:"flex",alignItems:"center",gap:4,marginTop:2}}><span style={{width:7,height:7,borderRadius:7,background:canli?"#22c55e":"#f59e0b"}}/>{canli?"Canlı":"Yedek mod"}</div>
          </div>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            {!bugunMu&&<button onClick={()=>setTarih(today())} style={{...navBtnStyle,fontSize:12,padding:"5px 9px"}}>Bugün</button>}
            <span style={{fontSize:20,fontWeight:700,fontVariantNumeric:"tabular-nums",color:"#1a1a2e"}}>{saatSimdi}</span>
          </div>
        </div>
        <div style={{display:"grid",gridTemplateColumns:`repeat(${MOBIL_ODALAR.length},1fr)`,gap:6,marginBottom:12}}>
          {MOBIL_ODALAR.map(([k,l])=>{
            const L=(listeler[k]||[]).filter(x=>!x.iptalSaati),g=L.filter(x=>x.geldi).length,a=aktifOda===k;
            return <button key={k} onClick={()=>{setAktifOda(k);setAcikKart(null);}} style={{padding:"10px 2px",borderRadius:12,border:a?"2px solid #6366f1":"1px solid #ddd",background:a?"#eef0ff":"#fff",color:a?"#4338ca":"#444",fontWeight:800,fontSize:12,cursor:"pointer",fontFamily:"inherit",lineHeight:1.2}}>
              {l}<div style={{fontSize:16,fontWeight:700,marginTop:2,fontVariantNumeric:"tabular-nums"}}>{g}/{L.length}</div>
            </button>;
          })}
        </div>
        <div style={{display:"flex",justifyContent:"flex-end",marginBottom:8}}>
          <button onClick={()=>siralaDegistir(siralama==="gelis"?"randevu":"gelis")} style={{background:"none",border:"none",color:"#6366f1",fontSize:12,fontWeight:600,cursor:"pointer",fontFamily:"inherit",padding:0}}>
            ⇅ {siralama==="gelis"?"Geliş sırası":"Randevu saati"}
          </button>
        </div>
        {siradaki&&(
          <div style={{marginBottom:14}}>
            <div style={{fontSize:11,fontWeight:800,color:"#6366f1",letterSpacing:1,marginBottom:5}}>SIRADAKİ →</div>
            <Kart s={siradaki} buyuk/>
          </div>
        )}
        {yukleniyor&&satirlar.length===0&&<div style={{padding:24,textAlign:"center",color:"#aaa"}}>Yükleniyor…</div>}
        {!yukleniyor&&satirlar.length===0&&<div style={{padding:28,textAlign:"center",color:"#aaa",background:"#fff",borderRadius:12,border:"1px solid #e8e6e0"}}>
          {aktifOda==="dr"?"Bugün için Dr İşlem listesi yok.":aktifOda==="tumu"?"Bugün için hasta yok.":"Bu odada randevu yok."}
        </div>}
        {satirlar.filter(s=>s.key!==siradaki?.key).map(s=><Kart key={s.key} s={s}/>)}
      </div>
    );
  }

  const fs=tamEkran?1.35:1; // tam ekranda yazılar büyür
  const toplam=satirlar.filter(s=>!s.iptalSaati).length,gelen=satirlar.filter(s=>s.geldi).length;

  const icerik=(
    <div ref={kapRef} style={tamEkran?{position:"fixed",inset:0,zIndex:2000,background:"#f5f4f1",overflowY:"auto",padding:"1.25rem 2rem"}:{}}>
      {/* Üst bar */}
      <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:12}}>
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
          {gorunenOdalar.map(([k,l])=>{
            const L=(listeler[k]||[]).filter(s=>!s.iptalSaati),g=L.filter(s=>s.geldi).length;
            const aktif=aktifOda===k;
            return <button key={k} onClick={()=>setAktifOda(k)} style={{padding:`${10*fs}px ${18*fs}px`,borderRadius:10,border:aktif?"2px solid #6366f1":"1px solid #ddd",background:aktif?"#eef0ff":"#fff",color:aktif?"#4338ca":"#444",fontWeight:600,fontSize:14*fs,cursor:"pointer",fontFamily:"inherit"}}>
              {l} <span style={{fontWeight:400,opacity:0.7}}>{g}/{L.length}</span>
            </button>;
          })}
        </div>
        <div style={{flex:1}}/>
        {!tamEkran&&<div style={{display:"flex",alignItems:"center",gap:4}}>
          <button onClick={()=>setTarih(addDays(tarih,-1))} style={navBtnStyle}>‹</button>
          <input type="date" value={tarih} onChange={e=>e.target.value&&setTarih(e.target.value)} style={{...inputStyle,width:150,padding:"6px 8px"}}/>
          <button onClick={()=>setTarih(addDays(tarih,1))} style={navBtnStyle}>›</button>
          {!bugunMu&&<button onClick={()=>setTarih(today())} style={navBtnStyle}>Bugün</button>}
        </div>}
        <span title={canli?"Anlık bağlantı açık":"Anlık bağlantı yok — 20 sn'de bir yenileniyor"} style={{fontSize:12*fs,color:canli?"#16a34a":"#b45309",display:"flex",alignItems:"center",gap:5}}>
          <span style={{width:8,height:8,borderRadius:8,background:canli?"#22c55e":"#f59e0b"}}/>{canli?"Canlı":"Yedek mod"}
        </span>
        <span style={{fontSize:20*fs,fontWeight:600,fontVariantNumeric:"tabular-nums",color:"#1a1a2e"}}>{saatSimdi}</span>
        {tamEkran
          ?<button onClick={tamEkranKapat} style={{...btnSecondary,fontSize:14*fs,background:"#fff"}}>✕ Kapat</button>
          :<>
            <button onClick={()=>listeYazdir("lazer")} title="Alex + Soprano listesini yazdır" style={{...btnSecondary,background:"#fff"}}>🖨 Alex/Soprano</button>
            <button onClick={()=>listeYazdir("dr")} title="Dr İşlem listesini yazdır" style={{...btnSecondary,background:"#fff"}}>🖨 Dr İşlem</button>
            <button onClick={tamEkranAc} style={{...btnSecondary,background:"#fff"}}>⛶ Tam Ekran</button>
          </>}
      </div>

      {tamEkran&&<div style={{fontSize:14*fs,color:"#666",marginBottom:8}}>{formatDate(tarih)} · Gelen {gelen}/{toplam}</div>}

      {!tamEkran&&(
        <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:10}}>
          <div style={{display:"inline-flex",border:"1px solid #ddd",borderRadius:8,overflow:"hidden",background:"#fff"}}>
            {[["randevu","Randevu saatine göre"],["gelis","Geliş sırasına göre"]].map(([k,l])=>(
              <button key={k} onClick={()=>siralaDegistir(k)} style={{padding:"6px 12px",border:"none",background:siralama===k?"#eef0ff":"transparent",color:siralama===k?"#4338ca":"#555",fontWeight:siralama===k?600:400,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>{l}</button>
            ))}
          </div>
          {(gelisIsaretleyebilir||drDuzenleyebilir)&&!randevusuz.acik&&aktifOda!=="tumu"&&<button onClick={()=>setRandevusuz(r=>({...r,acik:true}))} style={{...btnSecondary,padding:"6px 12px",fontSize:13,background:"#fff"}}>＋ Randevusuz hasta geldi</button>}
          {randevusuz.acik&&(
            <form onSubmit={randevusuzEkle} style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap",padding:"6px 8px",background:"#faf5ff",border:"1px solid #ddd6fe",borderRadius:8}}>
              <span style={{fontSize:12,color:"#6d28d9",fontWeight:600}}>{BH_ODALAR.find(o=>o[0]===aktifOda)?.[1]} · şimdi geldi:</span>
              <input autoFocus placeholder="Hasta adı soyadı" value={randevusuz.hasta} onChange={e=>setRandevusuz(r=>({...r,hasta:e.target.value}))} style={{...inputStyle,width:200,padding:"6px 10px"}}/>
              <input placeholder="İşlem (Lazer, Forma…)" value={randevusuz.islem} onChange={e=>setRandevusuz(r=>({...r,islem:e.target.value}))} style={{...inputStyle,width:170,padding:"6px 10px"}}/>
              <button type="submit" disabled={ekleniyor} style={{...btnPrimary,padding:"6px 14px",background:"#7c3aed"}}>Ekle</button>
              <button type="button" onClick={()=>setRandevusuz({acik:false,hasta:"",islem:""})} style={{...btnSecondary,padding:"6px 10px"}}>Vazgeç</button>
            </form>
          )}
        </div>
      )}

      {/* Dr İşlem — sekreter doktor takviminden elle girer */}
      {aktifOda==="dr"&&drDuzenleyebilir&&!tamEkran&&(
        <form onSubmit={manuelEkle} style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginBottom:10,padding:"10px 12px",background:"#fff",border:"1px dashed #cbd5e1",borderRadius:10}}>
          <span style={{fontSize:13,fontWeight:600,color:"#555",marginRight:4}}>＋ Dr randevusu:</span>
          <input ref={saatInputRef} type="time" step={300} required value={manuel.saat} onChange={e=>setManuel(m=>({...m,saat:e.target.value}))} style={{...inputStyle,width:115}}/>
          <input placeholder="Hasta adı soyadı" required value={manuel.hasta} onChange={e=>setManuel(m=>({...m,hasta:e.target.value}))} style={{...inputStyle,flex:2,minWidth:170}}/>
          <input placeholder="İşlem (Botoks, Dolgu…)" value={manuel.islem} onChange={e=>setManuel(m=>({...m,islem:e.target.value}))} style={{...inputStyle,flex:1,minWidth:130}}/>
          <select value={manuel.sure} onChange={e=>setManuel(m=>({...m,sure:e.target.value}))} style={{...inputStyle,width:95}}>
            <option value="">Süre</option>{BH_SURELER.map(d=><option key={d} value={d}>{d} dk</option>)}
          </select>
          <input placeholder="Not" value={manuel.notlar} onChange={e=>setManuel(m=>({...m,notlar:e.target.value}))} style={{...inputStyle,flex:1,minWidth:100}}/>
          <button type="submit" disabled={ekleniyor} style={btnPrimary}>{ekleniyor?"…":"Ekle"}</button>
          <span style={{width:1,alignSelf:"stretch",background:"#e5e7eb",margin:"0 4px"}}/>
          <label title="DoktorTakvimi → Randevu listesi → Yazdır → 'PDF olarak kaydet' (saatli) ya da Randevulara genel bakış → Excel" style={{...btnSecondary,background:"#f0fdf4",borderColor:"#86efac",color:"#166534",fontWeight:600,display:"inline-block"}}>
            📥 DoktorTakvimi (PDF / Excel)<input type="file" accept=".pdf,application/pdf,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={excelSec} style={{display:"none"}}/>
          </label>
          {listeler.dr.length>0&&<button type="button" onClick={drListeSil} title="Bu günün Dr İşlem listesinin tamamını sil" style={{...btnSecondary,background:"#fff",color:"#b91c1c",border:"1px solid #fca5a5",fontWeight:600}}>🗑 Tüm listeyi sil</button>}
        </form>
      )}

      {/* Tablo */}
      <div style={{background:"#fff",borderRadius:14,border:"1px solid #e8e6e0",overflow:"hidden"}}>
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:14*fs}}>
            <thead>
              <tr style={{background:"#fafaf8",color:"#888",fontSize:11*fs,textTransform:"uppercase",letterSpacing:0.5,textAlign:"left"}}>
                <th style={{padding:"10px 14px",width:70*fs}}>Saat</th>
                <th style={{padding:"10px 14px"}}>Hasta</th>
                <th style={{padding:"10px 14px"}}>{aktifOda==="dr"?"İşlem":aktifOda==="tumu"?"Bölge / İşlem":"Bölge"}</th>
                <th style={{padding:"10px 14px",width:130*fs}}>Durum</th>
                <th style={{padding:"10px 14px",width:80*fs}}>Geliş</th>
                {(aktifOda==="dr"||aktifOda==="tumu")&&<th style={{padding:"10px 14px",width:200*fs}}>K. saati</th>}
                <th style={{padding:"10px 14px",width:190*fs}}></th>
              </tr>
            </thead>
            <tbody>
              {yukleniyor&&satirlar.length===0&&<tr><td colSpan={8} style={{padding:24,textAlign:"center",color:"#aaa"}}>Yükleniyor…</td></tr>}
              {!yukleniyor&&satirlar.length===0&&<tr><td colSpan={8} style={{padding:28,textAlign:"center",color:"#aaa"}}>
                {aktifOda==="dr"?"Bu gün için Dr İşlem listesi yok. Doktor takvimindeki randevuları yukarıdan ekleyin.":aktifOda==="tumu"?"Bu gün için hasta yok.":"Bu gün bu odada randevu yok."}
              </td></tr>}
              {satirlar.map(s=>{
                const d=satirDurumu(s);
                const kd=s.oda==="dr"?kremDurum(s):null;
                const iptal=!!s.iptalSaati,soluk=iptal||s.randevuDurum==="Gelmedi";
                const hucre={padding:`${10*fs}px 14px`};
                return(
                  <tr key={s.key} title={eksikMetni(s)?"Eksik bilgi: "+eksikMetni(s):undefined} style={{background:d.satirBg,borderTop:"1px solid #f0efeb",transition:"background 0.3s",opacity:soluk?0.65:1,color:s.alinmaSaati?"#374151":iptal?"#9f1239":"inherit"}}>
                    <td style={{...hucre,fontWeight:600,fontVariantNumeric:"tabular-nums"}}>{s.randevusuz?"—":s.saat}</td>
                    <td style={{...hucre,fontWeight:600}}>
                      {aktifOda==="tumu"&&<BhOdaRozet oda={s.oda}/>}<span style={{textDecoration:iptal?"line-through":"none"}}>{s.hasta}</span>
                      <VipRozet bilgi={vipOf(s)}/>
                      {s.randevusuz&&<span style={{fontSize:10,fontWeight:700,color:"#7c3aed",background:"#ede9fe",padding:"1px 5px",borderRadius:4,marginLeft:6}}>Randevusuz</span>}
                      {eksikMetni(s)&&d.etiket===""&&<div style={{fontSize:11,color:"#c2410c",fontWeight:600,marginTop:2}}>⚠ Eksik: {eksikMetni(s)}</div>}
                      {!tamEkran&&(s.notlar||s.tel)&&<div style={{fontSize:11,color:"#999",fontWeight:400,marginTop:2}}>{[s.tel&&"📞 "+s.tel,s.notlar].filter(Boolean).join(" · ")}</div>}
                    </td>
                    <td style={{...hucre,color:iptal?"inherit":"#555",fontSize:13*fs}}>
                      {s.randevuDurum==="Rütuş"&&<span style={{fontSize:11,fontWeight:700,color:"#a16207",background:"#fef3c7",padding:"1px 6px",borderRadius:4,marginRight:6}}>Rütuş</span>}
                      {s.islem||"—"}
                    </td>
                    <td style={hucre}>{d.metin&&<span style={{fontSize:12*fs,fontWeight:700,color:d.renk,background:d.bg,padding:"3px 10px",borderRadius:20,whiteSpace:"nowrap"}}>{d.metin}</span>}
                      {canliBeklemeDk(s)!==null&&<BeklemeSatiri dk={canliBeklemeDk(s)} boyut={11*fs}/>}
                    </td>
                    <td style={{...hucre,fontWeight:700,color:"#166534",fontVariantNumeric:"tabular-nums"}} title={s.kaydeden?`İşaretleyen: ${s.kaydeden}`:""}>{s.gelisSaati||"—"}</td>
                    {(aktifOda==="dr"||aktifOda==="tumu")&&<td style={{padding:`${8*fs}px 14px`}}>{s.oda==="dr"?<KremGosterge s={s}/>:<span style={{color:"#bbb"}}>—</span>}</td>}
                    <td style={{padding:`${8*fs}px 14px`,textAlign:"right",whiteSpace:"nowrap"}}>
                      {gelisIsaretleyebilir&&!s.geldi&&!soluk&&<>
                        <button onClick={()=>iptalIsaretle(s,true)} disabled={islemde===s.key} style={{...btnSecondary,background:"#fff",color:"#b91c1c",border:"1px solid #fca5a5",padding:`${6*fs}px ${10*fs}px`,fontSize:13*fs,fontWeight:600,marginRight:6}}>✕ İptal</button>
                        <button onClick={()=>geldiIsaretle(s,true)} disabled={islemde===s.key} style={{...btnPrimary,background:"#16a34a",padding:`${7*fs}px ${16*fs}px`,fontSize:14*fs,fontWeight:600}}>✓ Geldi</button>
                      </>}
                      {s.geldi&&!s.alinmaSaati&&!iptal&&drDuzenleyebilir&&<button onClick={()=>alindiIsaretle(s,true)} disabled={islemde===s.key} style={{...btnPrimary,background:"#4b5563",padding:`${7*fs}px ${14*fs}px`,fontSize:14*fs,fontWeight:600}}>▶ Alındı</button>}
                      {!tamEkran&&<>
                        {iptal&&gelisIsaretleyebilir&&<button onClick={()=>iptalIsaretle(s,false)} style={{background:"none",border:"none",color:"#999",cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>↩ geri al</button>}
                        {s.alinmaSaati&&drDuzenleyebilir&&<button onClick={()=>alindiIsaretle(s,false)} style={{background:"none",border:"none",color:"#999",cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>↩ geri al</button>}
                        {gelisIsaretleyebilir&&s.geldi&&!kd&&!s.alinmaSaati&&!s.randevusuz&&<button onClick={()=>geldiIsaretle(s,false)} disabled={islemde===s.key} title="Geldi kaydını geri al" style={{...btnSecondary,padding:"5px 8px",fontSize:12*fs,background:"#fff",marginLeft:6}}>↩</button>}
                        {(s.oda==="dr"||s.randevusuz)&&drDuzenleyebilir&&<button onClick={()=>drSil(s)} title="Listeden sil" style={{marginLeft:6,background:"none",border:"none",color:"#dc2626",cursor:"pointer",fontSize:15}}>✕</button>}
                      </>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* DoktorTakvimi Excel önizleme — saat ve süre sekreter tarafından doldurulur */}
      {excelOnizleme&&(()=>{
        const S=excelOnizleme.satirlar,sec=S.filter(s=>s.sec),saatli=sec.filter(s=>bhSaatDuzelt(s.saat)).length;
        const dosyaTarih=[...new Set(S.map(s=>s.tarih).filter(Boolean))];
        const hucre={padding:"5px 6px",borderTop:"1px solid #f0efeb",verticalAlign:"middle"};
        const kucuk={...inputStyle,padding:"6px 8px",fontSize:13};
        return(
          <div onClick={()=>setExcelOnizleme(null)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16}}>
            <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:16,padding:"1.25rem",width:"100%",maxWidth:1050,maxHeight:"92vh",display:"flex",flexDirection:"column",boxShadow:"0 20px 60px rgba(0,0,0,0.2)"}}>
              <div style={modalTitleStyle}>📥 DoktorTakvimi — {dosyaTarih.map(t=>formatDate(t)).join(", ")||excelOnizleme.dosya}</div>
              <div style={{fontSize:13,color:"#555",marginBottom:8,lineHeight:1.5}}>
                {excelOnizleme.saatli
                  ?<>Saatler dosyadan okundu. Kontrol et, istersen <b>süre</b> ekle ve kaydet.</>
                  :<>Dosyada randevu saati yok. Doktor takvimine bakarak her hastanın <b>saatini</b>, istersen <b>süresini</b> gir. Sıra dosyadaki gibidir.</>}
                {dosyaTarih.length===1&&dosyaTarih[0]!==tarih&&<div style={{color:"#b45309",marginTop:4}}>⚠️ Dosya {formatDate(dosyaTarih[0])} tarihli. Kayıtlar o güne eklenecek.</div>}
              </div>
              <div style={{overflowY:"auto",border:"1px solid #eee",borderRadius:10,flex:1}}>
                <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
                  <thead><tr style={{background:"#fafaf8",color:"#888",fontSize:11,textTransform:"uppercase",textAlign:"left",position:"sticky",top:0}}>
                    <th style={{padding:"8px 6px",width:30}}><input type="checkbox" checked={S.every(s=>s.sec||s.iptal||s.mevcut)&&sec.length>0} onChange={e=>setExcelOnizleme(o=>({...o,satirlar:o.satirlar.map(s=>s.iptal||s.mevcut?s:{...s,sec:e.target.checked})}))}/></th>
                    <th style={{padding:"8px 6px",width:115}}>Saat *</th><th style={{padding:"8px 6px"}}>Hasta</th><th style={{padding:"8px 6px"}}>İşlem</th><th style={{padding:"8px 6px"}}>Not</th><th style={{padding:"8px 6px",width:95}}>Süre</th><th style={{padding:"8px 6px",width:90}}></th>
                  </tr></thead>
                  <tbody>{S.map(s=>(
                    <tr key={s.id} style={{opacity:s.sec?1:0.45,background:s.sec&&!bhSaatDuzelt(s.saat)?"#fffbeb":"#fff"}}>
                      <td style={hucre}><input type="checkbox" checked={s.sec} onChange={e=>excelSatirGuncelle(s.id,"sec",e.target.checked)}/></td>
                      <td style={hucre}><input type="time" step={300} value={s.saat} disabled={!s.sec} onChange={e=>excelSatirGuncelle(s.id,"saat",e.target.value)} style={{...kucuk,borderColor:s.sec&&!bhSaatDuzelt(s.saat)?"#f59e0b":"#ddd"}}/></td>
                      <td style={hucre}><input value={s.hasta} disabled={!s.sec} onChange={e=>excelSatirGuncelle(s.id,"hasta",e.target.value)} style={{...kucuk,fontWeight:600}}/>{s.tel&&<div style={{fontSize:11,color:"#999",marginTop:2}}>📞 {s.tel}</div>}</td>
                      <td style={hucre}><input value={s.islem} disabled={!s.sec} placeholder="İşlem" onChange={e=>excelSatirGuncelle(s.id,"islem",e.target.value)} style={kucuk}/></td>
                      <td style={hucre}><input value={s.notlar||""} disabled={!s.sec} placeholder="Not" onChange={e=>excelSatirGuncelle(s.id,"notlar",e.target.value)} style={{...kucuk,fontSize:12}}/></td>
                      <td style={hucre}><select value={s.sure} disabled={!s.sec} onChange={e=>excelSatirGuncelle(s.id,"sure",e.target.value)} style={kucuk}><option value="">—</option>{BH_SURELER.map(d=><option key={d} value={d}>{d} dk</option>)}</select></td>
                      <td style={{...hucre,fontSize:11,whiteSpace:"nowrap"}}>
                        {s.iptal&&<span style={{color:"#991b1b",background:"#fee2e2",padding:"2px 6px",borderRadius:4}}>{s.durum}</span>}
                        {s.mevcut&&<span style={{color:"#1e40af",background:"#dbeafe",padding:"2px 6px",borderRadius:4}}>Zaten listede</span>}
                        {!s.tarih&&<span style={{color:"#991b1b"}}>Tarih okunamadı</span>}
                      </td>
                    </tr>))}</tbody>
                </table>
              </div>
              <div style={{display:"flex",gap:8,justifyContent:"space-between",alignItems:"center",marginTop:12,flexWrap:"wrap"}}>
                <span style={{fontSize:13,color:saatli===sec.length?"#166534":"#b45309",fontWeight:600}}>Saat girilen: {saatli}/{sec.length}</span>
                <div style={{display:"flex",gap:8}}>
                  <button onClick={()=>setExcelOnizleme(null)} style={btnSecondary}>Vazgeç</button>
                  <button onClick={excelKaydet} disabled={ekleniyor||sec.length===0} style={{...btnPrimary,opacity:saatli===sec.length&&sec.length>0?1:0.6}}>{ekleniyor?"Kaydediliyor…":`${sec.length} hastayı ekle`}</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
  return icerik;
}

// ── HELPERS ──────────────────────────────────────────────────────────────────
const Label=({children})=><div style={{fontSize:12,fontWeight:600,color:"#888",marginBottom:5,textTransform:"uppercase",letterSpacing:0.5}}>{children}</div>;
const inputStyle={width:"100%",padding:"9px 12px",border:"1px solid #ddd",borderRadius:8,fontSize:14,fontFamily:"inherit",color:"#333",background:"#fff",outline:"none"};
const chipStyle=a=>({padding:"6px 14px",border:a?"1.5px solid #6366f1":"1px solid #ddd",borderRadius:20,background:a?"#eef0ff":"#fafaf8",color:a?"#4338ca":"#555",fontSize:13,cursor:"pointer",fontWeight:a?500:400,fontFamily:"inherit"});
const btnPrimary={padding:"9px 18px",background:"#6366f1",color:"#fff",border:"none",borderRadius:8,fontSize:14,fontWeight:500,cursor:"pointer",fontFamily:"inherit"};
const btnSecondary={padding:"9px 18px",background:"transparent",color:"#555",border:"1px solid #ddd",borderRadius:8,fontSize:14,cursor:"pointer",fontFamily:"inherit"};
const modalTitleStyle={fontSize:19,fontWeight:600,marginBottom:18};
