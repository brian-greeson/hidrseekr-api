// Local integration tests only. Keep synthetic images and history off external services.
delete process.env.DATABASE_URL;
const { createRelayServer } = await import("../dist/src/relay.js");
for (const port of [31086, 31087]) {
  const images = new Map();
  const server = createRelayServer(undefined, {
    async put(key, data) {
      images.set(key, data);
    },
    async get(key) {
      if (!images.has(key)) throw new Error("Photo expired");
      return images.get(key);
    },
    async remove(key) {
      images.delete(key);
    },
  });
  server.listen(port, "127.0.0.1", () => console.log("Simulator relay listening on", port));
}
