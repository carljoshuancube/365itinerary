// Short guest links: /s/<token> -> /#s-<token>
export const onRequest = ({ params, next }) => /^[\w-]{16,80}$/.test(params.t) ? new Response(null, { status: 307, headers: { Location: "/#s-" + params.t } }) : next();
