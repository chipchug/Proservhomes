/* Temporary "under construction" cover. To remove: delete the contents of this file (or set UC_ON=false). */
(function(){var UC_ON=true;if(!UC_ON)return;
var css='html,body{overflow:hidden!important}body>*:not(#uc-cover){visibility:hidden!important}#uc-cover{position:fixed;inset:0;z-index:2147483647;background:#fff;display:flex;align-items:center;justify-content:center;flex-direction:column;text-align:center;padding:24px;font-family:Barlow,"DM Sans",Arial,sans-serif;color:#111}#uc-cover img{width:220px;max-width:60vw;height:auto;margin-bottom:28px}#uc-cover h1{font-weight:900;font-size:clamp(28px,5vw,44px);letter-spacing:.03em;margin:0 0 10px;text-transform:uppercase}#uc-cover p{font-size:18px;color:#555;margin:0}';
var s=document.createElement('style');s.textContent=css;document.head.appendChild(s);
function add(){if(document.getElementById('uc-cover'))return;var d=document.createElement('div');d.id='uc-cover';d.innerHTML='<img src="/assets/logo-white.png" alt="ProServ Homes" onerror="this.style.display=\'none\'"><h1>Under Construction</h1><p>Coming soon.</p>';document.body.appendChild(d);}
if(document.body)add();else document.addEventListener('DOMContentLoaded',add);})();
