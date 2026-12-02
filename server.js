const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

const MONCASH_API =
  "https://sandbox.moncashbutton.digicelgroup.com/Api";

const MONCASH_GATEWAY =
  "https://sandbox.moncashbutton.digicelgroup.com/Moncash-middleware";

// Test API
app.get("/", (req, res) => {
  res.json({
    message: "MonCash API is running!"
  });
});

// Get MonCash access token
async function getMonCashToken() {
  const clientId = process.env.MONCASH_CLIENT_ID;
  const clientSecret = process.env.MONCASH_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("MonCash credentials are missing");
  }

  const credentials = Buffer
    .from(`${clientId}:${clientSecret}`)
    .toString("base64");

  const response = await fetch(`${MONCASH_API}/oauth/token`, {
    method: "POST",
    headers: {
      "Authorization": `Basic ${credentials}`,
      "Accept": "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "scope=read,write&grant_type=client_credentials"
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(JSON.stringify(data));
  }

  return data.access_token;
}

// Create MonCash payment
app.post("/moncash/payment", async (req, res) => {
  try {
    const { amount, orderId } = req.body;

    if (!amount || !orderId) {
      return res.status(400).json({
        error: "amount and orderId are required"
      });
    }

    const token = await getMonCashToken();

    const response = await fetch(
      `${MONCASH_API}/v1/CreatePayment`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Accept": "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          amount: amount,
          orderId: orderId
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json(data);
    }

    const paymentToken = data?.payment_token?.token;

    if (!paymentToken) {
      return res.status(500).json({
        error: "MonCash did not return a payment token",
        data
      });
    }

    const paymentUrl =
      `${MONCASH_GATEWAY}/Payment/Redirect?token=${paymentToken}`;

    res.json({
      success: true,
      orderId,
      amount,
      paymentUrl,
      data
    });

  } catch (error) {
    console.error("MonCash payment error:", error);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// S4C.1: authenticated sandbox payment lookup; no order mutation.
app.post("/moncash/verify", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (process.env.RAILWAY_ENVIRONMENT_NAME !== "staging" ||
      process.env.ZOT_MONCASH_VERIFY_TEST !== "true") {
    return res.status(404).json({ success: false });
  }
  const secret = process.env.ZOT_MONCASH_INTERNAL_KEY || "";
  const supplied = req.get("X-ZOT-Internal-Key") || "";
  const crypto = require("node:crypto");
  if (secret.length < 32 || Buffer.byteLength(secret) !== Buffer.byteLength(supplied) ||
      !crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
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
      body: JSON.stringify({ orderId }), signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    const payment = data?.payment;
    if (!response.ok || Number(data.status) !== 200 ||
        payment?.message !== "successful" || String(payment.reference) !== orderId ||
        !String(payment.transaction_id || "").trim() ||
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
