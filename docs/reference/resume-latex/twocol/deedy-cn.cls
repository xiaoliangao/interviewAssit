% deedy-cn.cls：改自 dyweb/Deedy-Resume-for-Chinese 的 OpenFonts.Chinese/deedy-resume-openfont.cls
% 原作者 Debarghya Das 等（见 AUTHORS），Apache License 2.0，见同目录 LICENSE。
% 改动（求职 App 内置模板）：
%   1. 字体按文件路径加载本机系统字体（宋体、Times New Roman），不随 App 带思源字体；
%   2. 加 xeCJK，中文行内能断行；
%   3. 两栏从两个 minipage 改成 paracol，超过一页时能接着排到第二页；
%   4. 去掉「Last Updated」日期块和参考文献相关设置；
%   5. 增加两档收紧（\cvdensity{1|2}）。
\ProvidesClass{deedy-cn}[2026/11/29 Deedy CN adapted]
\NeedsTeXFormat{LaTeX2e}
\DeclareOption*{\PassOptionsToClass{\CurrentOption}{article}}
\ProcessOptions\relax
\LoadClass{article}

\usepackage[a4paper, hmargin=1.25cm, vmargin=0.75cm]{geometry}
\usepackage[hidelinks]{hyperref}
\usepackage[usenames,dvipsnames]{xcolor}
\definecolor{date}{HTML}{666666}
\definecolor{primary}{HTML}{2b2b2b}
\definecolor{headings}{HTML}{6A6A6A}
\definecolor{subheadings}{HTML}{333333}

\usepackage{fontspec}
\usepackage{xeCJK}
\newcommand\cvF{/System/Library/Fonts/Supplemental/}
\setmainfont{Times New Roman.ttf}[Path=\cvF,Color=primary,BoldFont=Times New Roman Bold.ttf,ItalicFont=Times New Roman Italic.ttf,BoldItalicFont=Times New Roman Bold Italic.ttf]
\setCJKmainfont{Songti.ttc}[Path=\cvF,UprightFeatures={FontIndex=6},BoldFont=Songti.ttc,BoldFeatures={FontIndex=1},ItalicFont=Songti.ttc,ItalicFeatures={FontIndex=6},BoldItalicFont=Songti.ttc,BoldItalicFeatures={FontIndex=1}]

\usepackage{paracol}
\setlength{\columnsep}{0.02\textwidth}
\columnratio{0.25}
\globalcounter{section}\globalcounter{subsection}

\newcommand{\namesection}[3]{%
\centering{\fontsize{30pt}{30pt}\selectfont\bfseries #1#2}\\[5pt]
\centering{\color{headings}\fontsize{11pt}{11pt}\selectfont #3}
\noindent\makebox[\linewidth]{\color{headings}\rule{\paperwidth}{0.4pt}}
\vspace{-15pt}}

\usepackage{titlesec}
\titlespacing{\section}{0pt}{0pt}{0pt}
\titlespacing{\subsection}{0pt}{0pt}{0pt}
\newlength{\cvsep}\setlength{\cvsep}{8pt}
\newcommand{\sectionsep}{\vspace{\cvsep}}
\newcommand{\cvhead}{16pt}\newcommand{\cvsub}{12pt}\newcommand{\cvbody}{10pt}
\titleformat{\section}{\color{headings}\bfseries\fontsize{\cvhead}{1.5\dimexpr\cvhead\relax}\selectfont\raggedright}{}{0em}{}
\titleformat{\subsection}{\color{subheadings}\raggedright\bfseries\fontsize{\cvsub}{\cvsub}\selectfont}{}{0em}{}
\newcommand{\runsubsection}[1]{\color{subheadings}\fontsize{\cvsub}{\cvsub}\selectfont\bfseries {#1} \normalfont}
\newcommand{\descript}[1]{\color{subheadings}\raggedright\fontsize{\cvbody}{\cvbody}\selectfont {#1 \\} \normalfont}
\newcommand{\location}[1]{\color{headings}\raggedright\fontsize{\cvbody}{\cvbody}\selectfont {#1\\} \normalfont}
\newlength{\cvitemsep}\setlength{\cvitemsep}{1pt}
\newenvironment{tightemize}{\vspace{-\topsep}\begin{itemize}\itemsep\cvitemsep \parskip0pt \parsep0pt}{\end{itemize}\vspace{-\topsep}}

% 两档收紧：先收段距，再收边距、字号
\newcommand{\cvdensity}[1]{%
  \ifnum#1>0 \setlength{\cvsep}{5pt}\setlength{\cvitemsep}{0pt}\linespread{0.97}\selectfont\fi
  \ifnum#1>1 \setlength{\cvsep}{3pt}\newgeometry{a4paper,hmargin=1cm,vmargin=0.6cm}\renewcommand{\cvhead}{14pt}\renewcommand{\cvsub}{11pt}\renewcommand{\cvbody}{9.5pt}\fontsize{9.5pt}{12pt}\selectfont\fi}
\pagestyle{empty}
