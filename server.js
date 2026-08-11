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

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
