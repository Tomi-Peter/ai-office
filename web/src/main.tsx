import * as React from "react";
import {createRoot} from "react-dom/client";
import {Bot,Mail,ShieldCheck} from "lucide-react";
import Office from "./office";
import {officeAuth} from "./api";
import {createLoginApp} from "./login.js";
import "./style.css";
const App=createLoginApp(React,Office,{Bot,Mail,ShieldCheck},officeAuth);
createRoot(document.getElementById("root")!).render(React.createElement(App));
