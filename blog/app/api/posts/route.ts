import type { NextRequest } from "next/server";
import { createPost, listPosts, searchPosts } from "@/lib/posts";
import { getStore } from "@/lib/storage";
import { errorResponse, readJson } from "./http";

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q");
  const posts = query ? await searchPosts(getStore(), query) : await listPosts(getStore());
  return Response.json(posts);
}

export async function POST(request: Request) {
  try {
    const post = await createPost(getStore(), await readJson(request));
    return Response.json(post, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
