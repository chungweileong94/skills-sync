// Loaded only by fixture child processes. Git is restricted to local file transports
// by a companion executable in the fixture PATH. No real HTTP API is contacted.
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : input.toString();
  if (url.startsWith("https://skills.sh/api/search?"))
    return Response.json({
      skills: [
        {
          name: "release-notes",
          id: "fixture/tools/release-notes",
          source: "fixture/tools",
          installs: 12,
        },
      ],
    });
  return new Response("Offline fixture", { status: 404 });
};
