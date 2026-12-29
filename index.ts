// Edge Function «pet»: API игры и вебхук бота. Проверку JWT в настройках функции выключить.
const env = (k: string) => Deno.env.get(k) ?? "";
const TOKEN = env("BOT_TOKEN"), SECRET = env("WEBHOOK_SECRET"), WEBAPP = env("WEBAPP_URL");
const DEBUG = env("DEBUG") !== "0"; // кнопки проверки; перед запуском добавьте секрет DEBUG=0
const KEY: string = JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}").default ?? env("SUPABASE_SERVICE_ROLE_KEY");
const REST = env("SUPABASE_URL") + "/rest/v1/";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type" };
const REWARD = 5, LIMIT = 100;
const ACT: Record<string, [number, Record<string, number>]> = { // пауза в секундах, изменения шкал
  feed: [180, { food: 25, clean: -2 }], pet: [60, { mood: 10 }], brush: [300, { clean: 12, mood: 5 }],
  wash: [600, { clean: 45, mood: -5 }], play: [180, { mood: 25, food: -8, clean: -6 }],
};
const BREEDS: Record<string, number> = { dog: 5, cat: 5, bird: 4 };
class Bad extends Error {}
const clamp = (v: number) => Math.max(0, Math.min(100, v));

// запрос к базе; null означает конфликт уникальности
async function q(path: string, method = "GET", body?: unknown): Promise<any> {
  const headers: Record<string, string> = { apikey: KEY, "Content-Type": "application/json", Prefer: "return=representation" };
  if (!KEY.startsWith("sb_")) headers.Authorization = "Bearer " + KEY;
  const r = await fetch(REST + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 409) return null;
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

function tick(p: any, now: number) {
  const hours = (now - p.at) / 3600;
  p.at = now;
  p.food = clamp(p.food - 6 * hours);
  p.clean = clamp(p.clean - 3 * hours);
  p.mood = clamp(p.mood - 5 * hours);
  const low = Math.min(p.food, p.clean, p.mood);
  p.health = clamp(p.health + (low < 15 ? -2 : low > 50 ? 3 : 0) * hours);
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  if (p.day !== day) { p.day = day; p.earned = 0; }
}

const myMember = async (uid: number) => (await q(`members?uid=eq.${uid}`))[0];
const teamById = async (id: number) => (await q(`teams?id=eq.${id}`))[0];
async function dropIfEmpty(team: number) {
  if (!(await q(`members?team=eq.${team}`)).length) await q(`teams?id=eq.${team}`, "DELETE");
}

// изменение питомца: если напарник успел записать раньше (другая version), считаем заново
async function change(id: number, fn: (p: any, now: number) => void) {
  for (let n = 0; n < 6; n++) {
    const t = await teamById(id), p = t.data, now = Date.now() / 1000;
    tick(p, now);
    fn(p, now);
    const saved = await q(`teams?id=eq.${id}&version=eq.${t.version}`, "PATCH", { data: p, version: t.version + 1 });
    if (saved?.length) return;
  }
  throw new Bad("Попробуйте ещё раз");
}

async function game(uid: number, name: string, body: any) {
  const now = Date.now() / 1000, op = body.op;
  let me = await myMember(uid), gain = 0;

  if (op === "create" && !me) {
    const { sp, i } = body, petName = String(body.name ?? "").trim().slice(0, 16);
    if (!(sp in BREEDS) || !Number.isInteger(i) || i < 0 || i >= BREEDS[sp] || !petName) throw new Bad("Выберите питомца и имя");
    const data = { sp, i, name: petName, born: now, at: now, food: 60, clean: 70, mood: 65, health: 100, coins: 0, day: "", earned: 0, cd: {} };
    const [team] = await q("teams", "POST", { code: crypto.randomUUID().replaceAll("-", "").slice(0, 16), data });
    if (!(await q("members", "POST", { uid, team: team.id, slot: 1, name, seen: now }))) await q(`teams?id=eq.${team.id}`, "DELETE");
  } else if (op === "join") {
    const [target] = await q(`teams?code=eq.${encodeURIComponent(String(body.code))}`);
    if (!target) throw new Bad("Приглашение больше не действует");
    if (me?.team !== target.id) {
      const mates = await q(`members?team=eq.${target.id}`);
      const row = { uid, team: target.id, slot: mates.some((m: any) => m.slot === 1) ? 2 : 1, name, seen: now };
      const ok = mates.length < 2 && (me ? await q(`members?uid=eq.${uid}`, "PATCH", row) : await q("members", "POST", row));
      if (!ok) throw new Bad("В этой команде уже двое");
      if (me) await dropIfEmpty(me.team);
    }
  } else if (op === "reset" && DEBUG && me) {
    await q(`members?uid=eq.${uid}`, "DELETE");
    await dropIfEmpty(me.team);
  }

  me = await myMember(uid);
  if (!me) return { pet: null, members: [], debug: DEBUG };

  if (op === "act") {
    const rule = ACT[body.k];
    if (!rule) throw new Bad("Неизвестное действие");
    await change(me.team, (p, t) => {
      if ((p.cd[body.k] ?? 0) > t) throw new Bad("Это действие пока на паузе");
      const useful = Object.entries(rule[1]).some(([s, v]) => v > 0 && p[s] < 90);
      for (const [s, v] of Object.entries(rule[1])) p[s] = clamp(p[s] + v);
      p.cd[body.k] = t + rule[0];
      gain = useful ? Math.min(REWARD, LIMIT - p.earned) : 0;
      p.coins += gain;
      p.earned += gain;
    });
  } else if (op === "skip" && DEBUG) {
    await change(me.team, (p, t) => { p.at -= 6 * 3600; p.cd = {}; tick(p, t); });
  }

  await q(`members?uid=eq.${uid}`, "PATCH", { seen: now, name });
  const t = await teamById(me.team), pet = t.data;
  tick(pet, now);
  const members = (await q(`members?team=eq.${me.team}`)).map((m: any) => ({ name: m.name, me: m.uid === uid, online: now - m.seen < 20 }));
  pet.age = Math.min(30, (now - pet.born) / 86400);
  pet.cd = Object.fromEntries(Object.entries(pet.cd as Record<string, number>).map(([k, v]) => [k, Math.max(0, Math.round(v - now))]));
  return { pet, members, code: t.code, gain, debug: DEBUG, invite: `https://t.me/${await botName()}?start=join_${t.code}` };
}

let cachedName = "";
async function botName() {
  cachedName ||= (await (await fetch(`https://api.telegram.org/bot${TOKEN}/getMe`)).json()).result.username;
  return cachedName;
}

const enc = new TextEncoder();
async function hmac(key: BufferSource, text: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
// проверка подписи initData
async function checkUser(init: string) {
  const p = new URLSearchParams(init), hash = p.get("hash");
  p.delete("hash");
  const text = [...p].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const sign = await hmac(await hmac(enc.encode("WebAppData"), TOKEN), text);
  const hex = [...sign].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== hash || Date.now() / 1000 - Number(p.get("auth_date")) > 86400) return null;
  return JSON.parse(p.get("user")!);
}

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return new Response("pet");
  const webhook = req.headers.get("x-telegram-bot-api-secret-token");
  if (webhook !== null) { // сообщение от Telegram боту
    if (!SECRET || webhook !== SECRET) return new Response("no", { status: 401 });
    const m = (await req.json()).message;
    if (!m?.text?.startsWith("/start")) return new Response("ok");
    const code = m.text.split(" ")[1]?.match(/^join_(\w+)$/)?.[1];
    return reply({
      method: "sendMessage", chat_id: m.chat.id,
      text: code ? "Вас приглашают растить питомца вдвоём!" : "Ваш питомец ждёт!",
      reply_markup: { inline_keyboard: [[{ text: "🐾 Открыть", web_app: { url: code ? `${WEBAPP}?join=${code}` : WEBAPP } }]] },
    });
  }
  try {
    const body = await req.json();
    const user = await checkUser(String(body.init));
    if (!user) return reply({ error: "Откройте игру заново из бота" }, 401);
    return reply(await game(user.id, String(user.first_name).slice(0, 24), body));
  } catch (e) {
    if (e instanceof Bad) return reply({ error: e.message }, 400);
    console.error(e);
    return reply({ error: "Ошибка сервера" }, 500);
  }
});
