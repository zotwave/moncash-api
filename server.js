const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

const MONCASH_API =
  "https://sandbox.moncashbutton.digicelgroup.com/Api";

// Test API
app.get("/", (req, res) => {
  res.json({
    message: "MonCash API is running!"
  });
});

// ZOT 5X16J. Sandbox only. Never fall back to production merchant credentials.
const staging = process.env.RAILWAY_ENVIRONMENT_NAME === "staging";
const productionSandbox = process.env.RAILWAY_ENVIRONMENT_NAME === "production" &&
  process.env.ZOT_MONCASH_PRODUCTION_SANDBOX === "true";
const config = staging ? {
  id: process.env.MONCASH_CLIENT_ID,
  secret: process.env.MONCASH_CLIENT_SECRET,
  key: process.env.ZOT_MONCASH_INTERNAL_KEY
} : {
  id: process.env.MONCASH_SANDBOX_CLIENT_ID,
  secret: process.env.MONCASH_SANDBOX_CLIENT_SECRET,
  key: process.env.ZOT_MONCASH_SANDBOX_INTERNAL_KEY
};
const crypto = require("node:crypto");
function monCashTestAuthorized(req, res) {
  res.set("Cache-Control", "no-store");
  if ((!staging && !productionSandbox) ||
      process.env.ZOT_MONCASH_VERIFY_TEST !== "true") {
    res.status(404).json({ success: false }); return false;
  }
  const secret = config.key || "";
  const supplied = req.get("X-ZOT-Internal-Key") || "";
  if (Buffer.byteLength(secret) < 32 || Buffer.byteLength(secret) !== Buffer.byteLength(supplied) ||
      !crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
    res.status(401).json({ success: false, error: "Unauthorized" }); return false;
  }
  return true;
}

async function getMonCashToken() {
  const clientId = config.id;
  const clientSecret = config.secret;
  if (!clientId || !clientSecret) throw new Error("Credentials unavailable");
  const response = await fetch(`${MONCASH_API}/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64"),
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "scope=read,write&grant_type=client_credentials",
    redirect: "error",
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error("Provider authorization failed");
  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token.trim())
    throw new Error("Provider token unavailable");
  return data.access_token;
}

// Retire unauthenticated creation. Use the authenticated sandbox route only.
app.post("/moncash/payment", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.status(410).json({ success: false, error: "Legacy payment creation disabled" });
});

// Native sandbox checkout bridge; only persisted ZOT test order references.
app.post("/moncash/native-payment-test", async (req,res)=>{
 if(!monCashTestAuthorized(req,res))return;
 const {orderId,amountMinor}=req.body||{};
 if(typeof orderId!=="string"||!/^zothtg_[a-f0-9]{32}$/.test(orderId)||!Number.isSafeInteger(amountMinor)||amountMinor<1||amountMinor>100000000)return res.status(400).json({success:false});
 try{
  const token=await getMonCashToken();
  const r=await fetch(`${MONCASH_API}/v1/CreatePayment`,{method:"POST",headers:{Authorization:`Bearer ${token}`,Accept:"application/json","Content-Type":"application/json"},body:JSON.stringify({orderId,amount:amountMinor/100}),redirect:"error",signal:AbortSignal.timeout(15000)});
  const d=await r.json(), t=d?.payment_token?.token;
  if(!r.ok||typeof t!=="string"||!t.trim()||t.length>4096)throw Error("Payment creation not confirmed");
  const u=new URL("https://sandbox.moncashbutton.digicelgroup.com/Moncash-middleware/Payment/Redirect");u.searchParams.set("token",t);
  return res.json({success:true,mode:"sandbox",currency:"HTG",orderId,amountMinor,paymentUrl:u.href});
 }catch(_){return res.status(502).json({success:false,error:"Payment creation not confirmed; do not retry this reference."});}
});

// Only authenticated server-to-server callers can test OAuth. No payment.
app.post("/moncash/readiness", async (req, res) => {
  if (!monCashTestAuthorized(req, res)) return;
  if (!config.id || !config.secret)
    return res.status(503).json({ success: false, error: "Merchant credentials unavailable" });
  try {
    await getMonCashToken();
    return res.json({ success: true, mode: "sandbox", oauth: "verified",
      currency: "HTG", payment_created: false });
  } catch (_) {
    return res.status(502).json({ success: false, error: "Sandbox authorization not verified" });
  }
});

// S4C.1: authenticated sandbox payment lookup; no order mutation.
app.post("/moncash/verify", async (req, res) => {
  if (!monCashTestAuthorized(req, res)) return;
  const orderId = req.body?.orderId;
  if (typeof orderId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(orderId)) {
    return res.status(400).json({ success: false, error: "Invalid order ID" });
  }
  try {
    const token = await getMonCashToken();
    const response = await fetch(`${MONCASH_API}/v1/RetrieveOrderPayment`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json",
        "Content-Type": "application/json" },
      body: JSON.stringify({ orderId }), redirect: "error", signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    const payment = data?.payment;
    const cost = payment?.cost;
    const tx = payment?.transaction_id;
    const validTx = typeof tx === "string" ? tx.trim().length > 0 && tx.length <= 128 :
      Number.isSafeInteger(tx) && tx > 0;
    if (!response.ok || Number(data.status) !== 200 ||
        payment?.message !== "successful" || String(payment.reference) !== orderId ||
        !validTx || (payment.currency != null && payment.currency !== "HTG") ||
        !["string","number"].includes(typeof cost) ||
        !/^[0-9]{1,7}(?:[.][0-9]{1,2})?$/.test(String(cost)) || Number(cost)>1000000 ||
        !Number.isFinite(Number(payment.cost)) || Number(payment.cost) <= 0) {
      return res.status(409).json({ success: false, error: "Payment not verified" });
    }
    return res.json({ success: true, mode: "sandbox", orderId,
      transactionId: String(payment.transaction_id), amount: Number(payment.cost), currency: "HTG" });
  } catch (error) {
    console.warn("S4C.1 MonCash verification failed", error.name);
    return res.status(502).json({ success: false, error: "MonCash verification unavailable" });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
