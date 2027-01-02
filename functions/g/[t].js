// Short guest links: /g/<token> -> /#g-<token>
export const onRequest = ({ params, next }) => /^[\w-]{16,80}$/.test(params.t) ? new Response(null, { status: 307, headers: { Location: "/#g-" + params.t } }) : next();
