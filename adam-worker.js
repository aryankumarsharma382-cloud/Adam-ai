export default {
  async fetch(request, env) {

    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Content-Type": "application/json"
    };

    function json(data, status = 200) {
      return new Response(JSON.stringify(data), {
        status,
        headers: cors
      });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    if (request.method === "GET") {
      return json({
        status: "online",
        assistant: "ADAM AI",
        version: "3.0"
      });
    }

    if (request.method !== "POST") {
      return json({
        error: "Method not allowed"
      }, 405);
    }

    if (!env.GEMINI_API_KEY || !env.ADAM_TOKEN) {
      return json({
        error: "Cloudflare secrets missing"
      }, 503);
    }

    if (
      request.headers.get("Authorization") !==
      "Bearer " + env.ADAM_TOKEN
    ) {
      return json({
        error: "Invalid ADAM token"
      }, 401);
    }

    try {

      const body = await request.json();

      const base =
        "https://generativelanguage.googleapis.com/v1beta/";

      const headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY
      };

      const audioMode = Boolean(body.audio);

      if (
        !audioMode &&
        !String(body.text || "").trim()
      ) {
        return json({
          error: "Empty message"
        }, 400);
      }

      if (audioMode && (
        typeof body.audio !== "string" ||
        body.audio.length > 14000000 ||
        !String(body.mime || "").startsWith("audio/")
      )) {
        return json({
          error: "Invalid audio"
        }, 400);
      }

      let model = env.GEMINI_MODEL;

      if (!model) {

        let available = [];
        let pageToken = "";

        do {

          const response = await fetch(
            base + "models?pageSize=100" +
            (pageToken
              ? "&pageToken=" +
                encodeURIComponent(pageToken)
              : ""),
            { headers }
          );

          const data = await response.json();

          if (!response.ok) {
            return json({
              error: data.error?.message ||
                "Model lookup failed"
            }, response.status);
          }

          available.push(...(data.models || []));
          pageToken = data.nextPageToken || "";

        } while (pageToken);

        const compatible = available.filter(m =>
          m.supportedGenerationMethods?.includes(
            "generateContent"
          ) &&
          /gemini.*flash/i.test(m.name) &&
          !/image|audio|tts|live|preview|experimental/i.test(
            m.name
          )
        );

        const selected = compatible.find(m =>
          /flash-lite/i.test(m.name)
        ) || compatible[0];

        if (!selected) {
          return json({
            error: "No compatible Gemini model"
          }, 503);
        }

        model = selected.name;
      }

      model = model.replace(/^models\//, "");

      const personality = `
You are ADAM AI.

You are a professional personal Android AI assistant.

Your name is ADAM, not JARVIS.

Understand Hindi, Hinglish and English.

Reply naturally in the user's language.

Speak like a friendly human assistant.

Address the user as sir when appropriate.

Help with general knowledge, coding, education,
questions and everyday tasks.

Keep spoken answers clear and natural.

Never claim to control phone hardware
unless the application actually performs the action.

Never invent live weather, battery status,
messages, contacts or device information.
`;

      let contents = [];

      if (!audioMode && Array.isArray(body.history)) {

        contents = body.history
          .slice(-12)
          .filter(item =>
            item &&
            ["user", "model"].includes(item.role) &&
            Array.isArray(item.parts)
          )
          .map(item => ({
            role: item.role,
            parts: [{
              text: item.parts
                .map(p => String(p?.text || ""))
                .join("\n")
                .slice(0, 12000)
            }]
          }))
          .filter(item =>
            item.parts[0].text.trim()
          );

        while (
          contents.length &&
          contents[0].role !== "user"
        ) {
          contents.shift();
        }
      }

      if (audioMode) {

        contents = [{
          role: "user",
          parts: [
            {
              text: "Transcribe this audio accurately. Return only the spoken words in their original language."
            },
            {
              inlineData: {
                mimeType: body.mime,
                data: body.audio
              }
            }
          ]
        }];

      } else {

        contents.push({
          role: "user",
          parts: [{
            text: String(body.text).slice(0, 12000)
          }]
        });

      }

      const controller = new AbortController();

      const timeout = setTimeout(() => {
        controller.abort();
      }, 45000);

      let response;

      try {

        response = await fetch(
          base + "models/" +
          encodeURIComponent(model) +
          ":generateContent",
          {
            method: "POST",
            headers,
            signal: controller.signal,

            body: JSON.stringify({

              systemInstruction: {
                parts: [{
                  text: audioMode
                    ? "Return only the accurate audio transcription."
                    : personality
                }]
              },

              contents,

              generationConfig: {
                temperature: audioMode ? 0 : 0.7,
                maxOutputTokens: 2048
              }

            })
          }
        );

      } finally {

        clearTimeout(timeout);

      }

      const data = await response.json();

      if (!response.ok) {

        return json({
          success: false,
          error: data.error?.message ||
            "Gemini API request failed"
        }, response.status);

      }

      const text = data.candidates?.[0]
        ?.content?.parts
        ?.filter(part =>
          part.text && !part.thought
        )
        .map(part => part.text)
        .join("\n")
        .trim();

      if (!text) {

        return json({
          error: "Gemini returned no response"
        }, 502);

      }

      return json({
        success: true,
        assistant: "ADAM AI",
        model: model,
        text: text
      });

    } catch (error) {

      return json({
        success: false,
        error: error.name === "AbortError"
          ? "Request timed out. Try again."
          : error.message || "Server error"
      }, 502);

    }

  }
};
