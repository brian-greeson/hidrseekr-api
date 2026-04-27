// import type { Request, Response } from "express";
// import { describe, expect, it, vi } from "vitest";
// import { unauthorized } from "../src/domain/errors.js";
// import { errorHandler } from "../src/routes/routes.js";

// describe("http error handling", () => {
//   it("uses the spec error envelope for API errors", () => {
//     const response = mockResponse();
//     errorHandler(unauthorized(), {} as Request, response as unknown as Response, vi.fn());

//     expect(response.status).toHaveBeenCalledWith(401);
//     expect(response.json).toHaveBeenCalledWith({
//       error: {
//         code: "unauthorized",
//         message: "Authentication is required.",
//         details: null,
//       },
//     });
//   });
// });

// function mockResponse() {
//   return {
//     status: vi.fn().mockReturnThis(),
//     json: vi.fn().mockReturnThis(),
//   };
// }
