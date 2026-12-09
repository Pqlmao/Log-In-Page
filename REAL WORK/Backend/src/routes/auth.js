const express = require("express");
const { login, logout, register } = require("../controllers/authController");
const { authenticate } = require("../middleware/authMiddleware");
const { startOAuth, oauthCallback, exchangeOAuth } = require("../controllers/oauthController");

const router = express.Router();

router.post("/login", login);
router.post("/register", register);
router.get("/:provider/start", startOAuth);
router.get("/:provider/callback", oauthCallback);
router.post("/:provider/exchange", exchangeOAuth);
router.post("/logout", authenticate, logout);

module.exports = router;
