import z from 'zod';

export const authAppleExchangeSchema = z.object({
  identity_token: z.string().min(1),
  authorization_code: z.string().min(1),
});

export const passwordLoginSchema = z.object({
  email: z.email(),
  password: z.string().min(3).max(64),
})

export const passwordSignupSchema = z.object({
  email: z.email(),
  password: z.string().min(3).max(64),
  displayName: z.string().min(3).max(32)
})

