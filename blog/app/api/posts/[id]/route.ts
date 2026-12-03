import { deletePost, getPost, updatePost } from "@/lib/posts";
import { getStore } from "@/lib/storage";
import { errorResponse, readJson } from "../http";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  try {
    return Response.json(await getPost(getStore(), id));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const { id } = await params;
  try {
    return Response.json(await updatePost(getStore(), id, await readJson(request)));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  const { id } = await params;
  try {
    await deletePost(getStore(), id);
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
