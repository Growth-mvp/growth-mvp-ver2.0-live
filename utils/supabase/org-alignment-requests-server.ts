type RpcError = { code?: string | null; message?: string | null };

export function mapRequestRpcError(error: RpcError): { status: number; error: string } {
  switch (error.code) {
    case '42501':
      return { status: 403, error: 'forbidden' };
    case 'P0002':
      return { status: 404, error: 'request_not_found' };
    case '22023':
      if (error.message?.includes('assignee_not_admin')) return { status: 400, error: 'assignee_not_admin' };
      return { status: 400, error: 'invalid_input' };
    default:
      return { status: 500, error: 'failed_to_save' };
  }
}
