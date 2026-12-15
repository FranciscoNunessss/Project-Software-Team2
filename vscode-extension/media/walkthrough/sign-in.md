## Sign in

AdaptAI talks to an AdaptAI server. By default that is the **cloud server**; the setting `adaptai.backendUrl` changes it.

**Cloud server (the default)**

1. Create an account in the web app, if you have none.
2. In the web app, open **Profile > API tokens**, create a token and copy it.
3. Here, run **AdaptAI: Sign in with a token** and paste it.

The cloud server sleeps when nobody uses it. The first connection of the day can take up to about a minute and a half; AdaptAI says so while it waits.

**Local server**

Run it on your computer, set `adaptai.backendUrl` to its address (for example `http://127.0.0.1:8000`) and run **AdaptAI: Sign in** with your email and password.

The AdaptAI item in the status bar says whether the server is reachable.
