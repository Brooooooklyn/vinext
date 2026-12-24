using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services=[(name="main",worker=(modules=[(name="w.js",esModule=embed "w.js")],compatibilityDate="2026-12-01"))],sockets=[(name="http",address="127.0.0.1:8790",http=(),service="main")]);
