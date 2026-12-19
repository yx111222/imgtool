import { json, genCode, md5 } from "../_lib/util.js";

// 领码：POST /api/claim  { no: "爱发电订单号" }
// 用爱发电开放平台 query-order 校验订单真实且已支付，一单一码，重复领取返回同一个码。
const API = "https://afdian.com/api/open/query-order";

function sign(uid, token, params, ts) {
  return md5(token + "params" + params + "ts" + ts + "user_id" + uid);
}

async function queryPage(uid, token, page) {
  const params = JSON.stringify({ page });
  const ts = Math.floor(Date.now() / 1000);
  const body = { user_id: uid, params, ts, sign: sign(uid, token, params, ts) };
  const r = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

export async function onRequestPost({ request, env }) {
  if (!env.AFDIAN_USER_ID || !env.AFDIAN_TOKEN)
    return json({ ok: false, error: "领码服务未配置" }, 503);
  if (!env.CODES || !env.TZ_CODE_SECRET)
    return json({ ok: false, error: "服务未配置" }, 500);

  let no = "";
  try {
    const b = await request.json();
    no = String(b?.no || "").trim();
  } catch {}
  if (!no || no.length < 6) return json({ ok: false, error: "请输入爱发电订单号" }, 400);

  const saved = await env.CODES.get(`afdian:${no}`);
  if (saved) {
    try {
      const o = JSON.parse(saved);
      if (o.code) return json({ ok: true, code: o.code, repeat: true });
    } catch {}
  }

  const uid = env.AFDIAN_USER_ID;
  const token = env.AFDIAN_TOKEN;
  let found = null;
  for (let page = 1; page <= 3 && !found; page++) {
    let data;
    try {
      data = await queryPage(uid, token, page);
    } catch (e) {
      return json({ ok: false, error: "查询订单失败，请稍后重试" }, 502);
    }
    if (data?.ec !== 200) return json({ ok: false, error: "查询订单失败：" + (data?.em || "未知错误") }, 502);
    const list = data?.data?.list || [];
    found = list.find((o) => String(o.out_trade_no) === no) || null;
    if (list.length === 0) break;
  }

  if (!found) return json({ ok: false, error: "没找到这个订单号，请核对后重试" }, 404);
  if (Number(found.status) !== 2) return json({ ok: false, error: "该订单还未支付完成或已退款" }, 400);

  const { code } = await genCode(env.TZ_CODE_SECRET);
  await env.CODES.put(
    `code:${code}`,
    JSON.stringify({ unused: true, device: null, src: "afdian", order: no, at: Date.now() })
  );
  await env.CODES.put(`afdian:${no}`, JSON.stringify({ code, at: Date.now() }));
  return json({ ok: true, code });
}
