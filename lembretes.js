/**
 * Despertador da Rotina da Casa — roda no GitHub a cada 5 minutos (grátis).
 * Lê as missões no Firebase e manda as notificações para os celulares.
 * Não guarda nenhum dado aqui: tudo vem do Firebase.
 */
const admin = require("firebase-admin");

const sa = JSON.parse(process.env.FIREBASE_SA || "{}");
if (!sa.project_id) { console.error("Falta o segredo FIREBASE_SA no GitHub."); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();

const ATRASO_MAX = 90;          // o GitHub às vezes atrasa muito; ainda avisa até 90 min depois
const RESUMO = 20 * 60 + 30;    // 20:30 resumo para a mãe

function agoraSP() {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { key: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute), dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
const mins = (h) => { const [a, b] = String(h || "").split(":").map(Number); return Number.isFinite(a) ? a * 60 + (b || 0) : -1; };
// Quem recebe os avisos do bebê, por dia da semana (0 = domingo): [das, até] em minutos.
// Mãe: sábado e domingo o dia todo; terça e sexta a partir de 12:00.
// Cuidador: segunda, quarta e quinta o dia todo; terça e sexta até 12:00.
const DIA = [0, 24 * 60], MANHA = [0, 12 * 60], TARDE = [12 * 60, 24 * 60];
const COM_BEBE = {
  mae: { 0: DIA, 6: DIA, 2: TARDE, 5: TARDE },
  cuidador: { 1: DIA, 3: DIA, 4: DIA, 2: MANHA, 5: MANHA }
};
let comBebe = () => true;
const nome = (id) => (id === "mae" ? "Mãe" : id.charAt(0).toUpperCase() + id.slice(1));

(async () => {
  const now = agoraSP();
  comBebe = (papel, m) => { const j = COM_BEBE[papel]?.[now.dow]; return !!j && m >= j[0] && m < j[1]; };
  const venceu = (alvo) => alvo >= 0 && alvo <= now.min && alvo > now.min - ATRASO_MAX;

  const [tSnap, aSnap, dSnap, mSnap, avRef] = await Promise.all([
    db.collection("tarefas").get(),
    db.collection("agenda").where("data", "==", now.key).get(),
    db.collection("dias").where("data", "==", now.key).get(),
    db.collection("membros").get(),
    Promise.resolve(db.collection("avisos").doc(now.key))
  ]);
  const avSnap = await avRef.get();
  const jaFoi = avSnap.exists ? avSnap.data() : {};

  const pessoas = new Set(), filhos = new Set(), cuidadores = new Set();
  mSnap.forEach((d) => {
    const m = d.data();
    if (m.papel === "cuidador") { cuidadores.add(m.pessoa); return; }
    pessoas.add(m.pessoa); if (m.papel === "filho") filhos.add(m.pessoa);
  });
  const dias = {};
  dSnap.forEach((d) => { const x = d.data(); dias[x.quem] = x; });
  const dia = (q) => dias[q] || { t: {}, ref: {}, agua: 0 };

  const msgs = [];
  const add = (chave, para, titulo, texto) => { if (!jaFoi[chave]) msgs.push({ chave, para, titulo, texto }); };

  const hoje = [];
  tSnap.forEach((d) => {
    const t = { id: d.id, ...d.data() };
    if (Array.isArray(t.dias) && t.dias.length && !t.dias.includes(now.dow)) return;
    hoje.push(t);
    const m = mins(t.hora);
    // Missões de quem não usa o app (ex.: bebê) avisam outra pessoa (campo "avisar")
    if (t.avisar) {
      if (!dia(t.quem).t?.[t.id] && venceu(m)) for (const q of new Set([t.avisar, ...cuidadores])) if (comBebe(cuidadores.has(q) ? "cuidador" : "mae", m)) add(`t_${t.id}_${q}`, q, `🍼 ${t.rotulo || "Rotina"}: ${t.titulo}`, `Horário: ${t.hora}`);
      return;
    }
    const quem = t.quem === "familia" ? [...pessoas] : [t.quem];
    for (const q of quem) {
      if (dia(q).t?.[t.id]) continue;
      const k1 = `t_${t.id}_${q}`, k2 = `t30_${t.id}_${q}`;
      if (venceu(m + 30)) { if (!jaFoi[k2]) { add(k2, q, "Ainda dá tempo! ⭐", `Falta marcar: ${t.titulo}`); jaFoi[k1] = true; } }
      else if (venceu(m)) add(k1, q, "⏰ Hora da missão!", `${t.titulo} · vale ${t.estrelas || 1} ⭐`);
    }
  });

  for (const q of filhos) {
    const d = dia(q), r = d.ref || {};
    if (venceu(13 * 60) && !r.almoco) add(`alm_${q}`, q, "🍛 Já almoçou?", "Tire foto do prato e ganhe estrela!");
    if (venceu(16 * 60) && !r.lanche) add(`lan_${q}`, q, "🍎 Hora do lanche", "Fruta no lanche vale estrela!");
    if (venceu(16 * 60 + 30) && (d.agua || 0) < 3) add(`agua_${q}`, q, "💧 Água!", `Você bebeu ${d.agua || 0} de 6 copos hoje.`);
    if (venceu(19 * 60 + 30) && !r.jantar) add(`jan_${q}`, q, "🍲 Jantar", "Não esqueça de marcar o jantar no app.");
  }

  aSnap.forEach((d) => {
    const a = d.data();
    const ma = mins(a.hora);
    if (!(venceu(ma - 60) && now.min < ma)) return;
    const quem = a.quem === "familia" ? [...pessoas] : a.quem === "giovanna" ? ["mae", ...cuidadores] : [a.quem, "mae"];
    for (const q of new Set(quem)) add(`ag_${d.id}_${q}`, q, `📅 Daqui a 1 hora: ${a.titulo}`, `${a.hora}${a.local ? " · " + a.local : ""}`);
  });

  if (venceu(RESUMO)) {
    const linhas = [...filhos].map((q) => {
      const ts = hoje.filter((t) => t.quem === q), feitas = ts.filter((t) => dia(q).t?.[t.id]).length;
      return `${nome(q)}: ${feitas}/${ts.length} missões, ${Object.values(dia(q).ref || {}).filter(Boolean).length} no prato, ${dia(q).agua || 0} copos`;
    });
    add("resumo", "mae", "Resumo do dia 🌙", linhas.join(" · "));
  }

  console.log(`${now.key} ${Math.floor(now.min / 60)}:${String(now.min % 60).padStart(2, "0")} — ${msgs.length} aviso(s)`);
  if (!msgs.length) return;

  const tokSnap = await db.collection("tokens").get();
  const tokens = {};
  tokSnap.forEach((d) => { const p = d.data().pessoa; (tokens[p] = tokens[p] || []).push(d.id); });

  const enviados = {}, invalidos = new Set();
  for (const m of msgs) {
    const lista = tokens[m.para] || [];
    enviados[m.chave] = true; // marca mesmo sem celular, para não repetir
    if (!lista.length) continue;
    const res = await admin.messaging().sendEachForMulticast({
      tokens: lista,
      notification: { title: m.titulo, body: m.texto },
      webpush: { notification: { icon: "https://rotina-da-casa-a8cfc.web.app/icons/icon-192.png", tag: m.chave }, fcmOptions: { link: "https://rotina-da-casa-a8cfc.web.app/" } }
    });
    res.responses.forEach((r, i) => {
      const c = r.error?.code || "";
      if (c.includes("not-registered") || c.includes("invalid-registration-token") || c.includes("invalid-argument")) invalidos.add(lista[i]);
    });
    console.log(`→ ${m.para}: ${m.titulo} (${res.successCount}/${lista.length})`);
  }
  await avRef.set(enviados, { merge: true });
  await Promise.all([...invalidos].map((t) => db.collection("tokens").doc(t).delete()));
})().catch((e) => { console.error(e); process.exit(1); });

