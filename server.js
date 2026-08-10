const express = require("express");

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Test API
app.get("/", (req, res) => {
  res.json({
    message: "MonCash API is running!"
  });
});

// MonCash Return URL
app.get("/moncash/return", (req, res) => {
  res.send("MonCash payment returned successfully.");
});

// MonCash Alert URL
app.post("/moncash/alert", (req, res) => {
  console.log("MonCash Alert:", req.body);
  res.status(200).send("OK");
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
