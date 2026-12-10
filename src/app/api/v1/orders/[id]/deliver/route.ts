import { handleOrderTransitionRequest } from "@/lib/http";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleOrderTransitionRequest(request, id, "delivered");
}
