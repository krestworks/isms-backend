"use strict";
const prisma = require("../config/prisma");

/**
 * Create a notification for a user.
 * Silently swallows errors so a notification failure never breaks the main flow.
 */
async function notify(userId, { type, title, message, link }) {
  try {
    if (!userId) return;
    await prisma.notification.create({
      data: { userId, type, title, message, link: link || null },
    });
  } catch (_) { /* never propagate */ }
}

module.exports = { notify };
