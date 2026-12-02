
import { DurableObject } from "cloudflare:workers";

// Worker اصلی
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const match = url.pathname.match(
      /^\/room\/([a-zA-Z0-9_-]{3,32})$/
    );

    if (!match) {
      return new Response(
        "Minecraft 2D Multiplayer Server is running!",
        { status: 200 }
      );
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket connection required", {
        status: 426
      });
    }

    const id = env.ROOMS.idFromName(match[1]);
    const room = env.ROOMS.get(id);

    return room.fetch(request);
  }
};


// سرور هر اتاق
export class Room extends DurableObject {

  // ساخت ۱۰ ربات
  async ensureBots() {
    let bots = await this.ctx.storage.get("bots");

    if (!Array.isArray(bots) || bots.length !== 10) {
      const names = [
        "Ali",
        "Sara",
        "Mammad",
        "Fatima",
        "Armin",
        "Nastya",
        "Reza",
        "Mina",
        "Amir",
        "Parsa"
      ];

      const now = Date.now();

      bots = names.map((name, i) => ({
        id: "bot_" + i,
        name,
        bot: true,

        x: 1050 + i * 65,
        y: 252,
        groundY: 252,

        facing: Math.random() < 0.5 ? 1 : -1,
        direction: Math.random() < 0.5 ? 1 : -1,
        speed: 20 + Math.random() * 16,

        turnAt: now + 1000 + Math.random() * 3000,
        jumpAt: now + 1500 + Math.random() * 5000,
        jumpStart: 0
      }));

      await this.ctx.storage.put("bots", bots);

      // به بازیکن‌هایی که از قبل آنلاین هستند هم اطلاع بده
      for (const bot of bots) {
        this.broadcast({
          type: "player_joined",
          player: this.publicBot(bot)
        });
      }
    }

    return bots;
  }


  // فقط اطلاعات قابل ارسال ربات
  publicBot(bot) {
    return {
      id: bot.id,
      name: bot.name,
      x: bot.x,
      y: bot.y,
      facing: bot.facing,
      bot: true
    };
  }


  // فعال کردن حرکت دائمی ربات‌ها
  async scheduleBotAlarm() {
    const alarm = await this.ctx.storage.getAlarm();

    if (alarm === null) {
      await this.ctx.storage.setAlarm(Date.now() + 250);
    }
  }


  // اتصال بازیکن
  async fetch(request) {
    const url = new URL(request.url);

    const name = (url.searchParams.get("name") || "Player")
      .trim()
      .slice(0, 16);

    const bots = await this.ensureBots();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const player = {
      id: crypto.randomUUID(),
      name,
      x: 1350,
      y: 252,
      facing: 1
    };

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(player);

    // بازیکنان واقعی
    const realPlayers = this.ctx.getWebSockets()
      .filter(ws => ws !== server)
      .map(ws => ws.deserializeAttachment())
      .filter(Boolean);

    // بازیکنان واقعی + ۱۰ ربات
    server.send(JSON.stringify({
      type: "welcome",
      player,
      players: [
        ...realPlayers,
        ...bots.map(bot => this.publicBot(bot))
      ]
    }));

    this.broadcast({
      type: "player_joined",
      player
    }, server);

    await this.scheduleBotAlarm();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }


  // حرکت دائمی ربات‌ها
  async alarm() {
    const sockets = this.ctx.getWebSockets();

    // اگر هیچ بازیکنی آنلاین نیست، فعلاً متوقف شو
    if (sockets.length === 0) return;

    const bots = await this.ensureBots();
    const now = Date.now();

    for (const bot of bots) {

      // تغییر تصادفی جهت حرکت
      if (now >= bot.turnAt) {
        if (Math.random() < 0.7) {
          bot.direction *= -1;
        } else {
          bot.direction = Math.random() < 0.5 ? -1 : 1;
        }

        bot.speed = 20 + Math.random() * 25;
        bot.turnAt = now + 1200 + Math.random() * 3500;
      }

      // حرکت افقی
      bot.x += bot.direction * bot.speed;
      bot.facing = bot.direction;

      // محدودیت محدوده حرکت
      if (bot.x < 900) {
        bot.x = 900;
        bot.direction = 1;
      }

      if (bot.x > 1900) {
        bot.x = 1900;
        bot.direction = -1;
      }

      // پرش تصادفی
      if (!bot.jumpStart && now >= bot.jumpAt) {
        bot.jumpStart = now;
        bot.jumpAt = now + 2000 + Math.random() * 5000;
      }

      // انیمیشن پرش
      if (bot.jumpStart) {
        const progress = (now - bot.jumpStart) / 850;

        if (progress < 1) {
          bot.y =
            bot.groundY -
            Math.sin(Math.PI * progress) * 95;
        } else {
          bot.y = bot.groundY;
          bot.jumpStart = 0;
        }
      } else {
        bot.y = bot.groundY;
      }

      // ارسال موقعیت جدید به همه بازیکنان
      this.broadcast({
        type: "player_moved",
        player: this.publicBot(bot)
      });
    }

    await this.ctx.storage.put("bots", bots);

    // اجرای حرکت بعدی
    await this.ctx.storage.setAlarm(Date.now() + 250);
  }


  // دریافت پیام بازیکن واقعی
  webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > 2048) {
      return;
    }

    let data;

    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    const player = ws.deserializeAttachment();

    if (!player || data.type !== "move") {
      return;
    }

    if (
      !Number.isFinite(data.x) ||
      !Number.isFinite(data.y) ||
      Math.abs(data.x) > 100000 ||
      Math.abs(data.y) > 100000
    ) {
      return;
    }

    player.x = data.x;
    player.y = data.y;

    if (data.facing === 1 || data.facing === -1) {
      player.facing = data.facing;
    }

    ws.serializeAttachment(player);

    this.broadcast({
      type: "player_moved",
      player
    }, ws);
  }


  // ارسال پیام به بازیکنان اتاق
  broadcast(data, except = null) {
    const message = JSON.stringify(data);

    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;

      try {
        ws.send(message);
      } catch {
        // نادیده گرفتن اتصال‌های قطع‌شده
      }
    }
  }


  // خروج بازیکن
  webSocketClose(ws, code, reason) {
    const player = ws.deserializeAttachment();

    if (player) {
      this.broadcast({
        type: "player_left",
        playerId: player.id
      }, ws);
    }

    if (
      code >= 1000 &&
      code < 5000 &&
      ![1004, 1005, 1006, 1015].includes(code)
    ) {
      ws.close(code, reason);
    } else {
      ws.close();
    }
  }
}
