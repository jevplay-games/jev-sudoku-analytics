// Runs only when Discord launches the game as an Activity (the URL carries frame_id).
// The SDK is vendored at /vendor/ because the page's CSP allows scripts from this origin only.
// The SDK waits for Discord's handshake for ever, and the first board waits for this sign-in. When Discord stays silent, give up and let the
// page start without an account. The steps after it then never run, so a late answer cannot sign in
// mid-game.
const READY_TIMEOUT_MS = 5000;
async function ready(sdk) {
  let timer;
  try { await Promise.race([sdk.ready(), new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('Discord did not answer.')), READY_TIMEOUT_MS); })]); }
  finally { clearTimeout(timer); }
}
export async function signInWithDiscord(api) {
  const {DiscordSDK}=await import('/vendor/discord-embedded-app-sdk.js');
  const {clientId}=await api('/api/activity/config');
  const sdk=new DiscordSDK(clientId);
  await ready(sdk);
  const {code}=await sdk.commands.authorize({client_id:clientId,response_type:'code',state:'',prompt:'none',scope:['identify']});
  const session=await api('/api/activity/session',{method:'POST',body:{code}});
  await sdk.commands.authenticate({access_token:session.accessToken});
  return {token:session.token,csrf:session.csrf,user:session.user};
}
