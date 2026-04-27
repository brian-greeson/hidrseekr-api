import { Router } from 'express';
import { exchangeAppleCredentials, passwordLogin, passwordSignup } from '../services/authService.js';
import { authAppleExchangeSchema, parseOrThrow, passwordLoginSchema, passwordSignupSchema } from '../domain/validation.js';

const authRouter = Router();

authRouter.post(
  "/auth/apple/exchange",
  async (req, res) => {
    const input = parseOrThrow(authAppleExchangeSchema, req.body);
    res.status(200).json(await exchangeAppleCredentials(input));
  });

authRouter.post("/auth/login", async (req, res) => {
  // const input = parseOrThrow(authAppleExchangeSchema, req.body);
  const creds = parseOrThrow(passwordLoginSchema, req.body);
  console.log("login")
  const loginResponse =await   passwordLogin(creds);
  return res.status(200).json(loginResponse);
})

authRouter.post("/auth/signup",
  async (req, res) => {
    const input = parseOrThrow(passwordSignupSchema, req.body)
    const player = await passwordSignup(input);
    return res.status(200).json({ player });
  }
)

export default authRouter