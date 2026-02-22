import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextResponse } from "next/server";

const redis = process.env.UPSTASH_REDIS_REST_URL
  ? new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN!,
    })
  : null;

// 20 req/min per user for chat
const chatLimiter = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(20, "1 m") })
  : null;

// 5 req/min per user for deploy
const deployLimiter = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(5, "1 m") })
  : null;

type RateLimitResult = { limited: false } | { limited: true; response: NextResponse };

export async function checkChatLimit(userId: string): Promise<RateLimitResult> {
  if (!chatLimiter) return { limited: false };
  const { success } = await chatLimiter.limit(userId);
  if (!success) return { limited: true, response: NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 }) };
  return { limited: false };
}

export async function checkDeployLimit(userId: string): Promise<RateLimitResult> {
  if (!deployLimiter) return { limited: false };
  const { success } = await deployLimiter.limit(userId);
  if (!success) return { limited: true, response: NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 }) };
  return { limited: false };
}
