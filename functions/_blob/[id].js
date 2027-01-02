import { relay, tail } from '../_lib/relay.js';
export const onRequest = ({ request, params }) => relay(request, "https://br-rapid-boat-bhld93gh-api.compute.c-10.eu-central-1.aws.neon.tech/photo/" + tail(params.id) + new URL(request.url).search);
