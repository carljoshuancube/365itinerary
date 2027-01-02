import { relay, tail } from '../_lib/relay.js';
export const onRequest = ({ request, params }) => relay(request, "https://br-rapid-boat-bhld93gh-auto.compute.c-10.eu-central-1.aws.neon.tech/auto/" + tail(params.path) + new URL(request.url).search);
