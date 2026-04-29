import { Router } from 'express';
import { exchangeAppleCredentials, passwordLogin, passwordSignup } from '../services/authService.js';
import { authAppleExchangeSchema, passwordLoginSchema, passwordSignupSchema } from '../validation/authValidators.js';
import { parseOrThrow } from '../domain/validation.js';

const authRouter = Router();

authRouter.post(
  "/auth/apple/exchange",
  async (req, res) => {
    const input = parseOrThrow(authAppleExchangeSchema, req.body);
    const appleAuthResponse = await exchangeAppleCredentials(input)
    res.status(200).json(appleAuthResponse);
  });

authRouter.post("/auth/login", async (req, res) => {
  const creds = parseOrThrow(passwordLoginSchema, req.body);
  console.log("login")
  const loginResponse = await passwordLogin(creds);
  return res.status(200).json(loginResponse);
})
// authRouter.post("/auth/login/apple", async (req, res) => {
//   const creds = parseOrThrow(authAppleExchangeSchema, req.body);
//   console.log("login")
//   const loginResponse = await passwordLogin(creds);
//   return res.status(200).json(loginResponse);
// })
authRouter.post("/auth/signup",
  async (req, res) => {
    const input = parseOrThrow(passwordSignupSchema, req.body)
    const player = await passwordSignup(input);
    return res.status(200).json({ player });
  }
)

export default authRouter