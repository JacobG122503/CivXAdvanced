/**
 * Local names. Each place gets a weighted mix of name pools for its country (and, in a few
 * countries, its part of the country); a household draws one pool for its family name, and
 * children are named from the pool their family name comes from.
 */
import { countryAt } from '../world/countries';
import type { Rng } from './rng';

export interface Pool {
  id: string;
  m: string[];
  f: string[];
  s: string[];
  /** Feminine form of a family name, where the language has one. */
  fem?: (s: string) => string;
}
export type NameMix = { pool: Pool; w: number }[];

const w = (s: string) => s.trim().split(/\s+/).map((x) => x.replace(/_/g, ' '));

const slavic = (s: string) =>
  /(ski|cki|dzki)$/.test(s) ? s.slice(0, -1) + 'a' : s;
const russian = (s: string) =>
  /(ov|ev|ёv|in|yn)$/.test(s) ? s + 'a' : /(sky|skiy)$/.test(s) ? s.replace(/(sky|skiy)$/, 'skaya') : s;
const czech = (s: string) =>
  s.endsWith('ý') ? s.slice(0, -1) + 'á'
  : s.endsWith('a') ? s.slice(0, -1) + 'ová'
  : s.endsWith('ek') ? s.slice(0, -2) + 'ková'
  : s.endsWith('ěk') ? s.slice(0, -2) + 'ková'
  : s.endsWith('ec') ? s.slice(0, -2) + 'cová'
  : s + 'ová';
const greek = (s: string) => (s.endsWith('os') ? s.slice(0, -2) + 'ou' : s.endsWith('is') ? s.slice(0, -1) : s.endsWith('as') ? s.slice(0, -1) : s);
const lithuanian = (s: string) => (s.endsWith('as') ? s.slice(0, -2) + 'ienė' : s.endsWith('us') ? s.slice(0, -2) + 'uvienė' : s.endsWith('is') ? s.slice(0, -2) + 'ienė' : s);
const latvian = (s: string) => (s.endsWith('š') ? s.slice(0, -1) + 'a' : s.endsWith('is') ? s.slice(0, -2) + 'e' : s.endsWith('ons') ? s.slice(0, -1) + 'e' : s.endsWith('s') ? s.slice(0, -1) + 'a' : s);
const icelandic = (s: string) => (s.endsWith('son') ? s.slice(0, -3) + 'dóttir' : s);

const US_M = w(`James John Robert Michael William David Richard Joseph Thomas Christopher Daniel Matthew Anthony Mark Steven
  Andrew Joshua Ryan Brandon Tyler Jacob Ethan Mason Logan Liam Noah Oliver Elijah Lucas Henry Wyatt Carter Jackson Austin
  Cody Dylan Kyle Travis Gary Dennis Larry Scott Brian Kevin Jason Justin Eric Aaron Nathan Caleb Hunter Colton Bryce Grayson
  Owen Levi Landon Chase Gavin Brett Dustin Shane Randy Jeff Greg Doug Todd Chad`);
const US_F = w(`Mary Patricia Jennifer Linda Elizabeth Barbara Susan Jessica Sarah Karen Lisa Nancy Ashley Emily Megan Amanda
  Brittany Samantha Rachel Lauren Hannah Madison Olivia Emma Ava Sophia Isabella Mia Harper Evelyn Abigail Avery Ella Scarlett
  Grace Chloe Addison Brooklyn Kayla Taylor Morgan Heather Amy Michelle Kimberly Donna Debra Carol Sandra Julie Kelsey Paige
  Hailey Kaylee Brianna Allison Courtney Shelby Tiffany Crystal Peggy Brenda Tammy Kristen`);
const US_S = w(`Smith Johnson Williams Brown Jones Miller Davis Wilson Anderson Taylor Thomas Moore Martin Jackson Thompson
  White Harris Clark Lewis Robinson Walker Young Allen King Wright Scott Hill Green Adams Baker Nelson Carter Mitchell Roberts
  Turner Phillips Campbell Parker Evans Edwards Collins Stewart Morris Murphy Cook Rogers Morgan Cooper Peterson Bailey Reed
  Kelly Howard Cox Ward Richardson Wood Watson Brooks Bennett Gray Hughes Price Myers Long Foster Sanders Ross Fisher
  Henderson Coleman Jenkins Perry Powell Sullivan Russell Hayes Bryant Graham Wallace Hamilton Washington Ellis Griffin
  Butler Simmons Marshall Owens Harrison Gibson Wells Hunt Stone Webb Tucker Porter Hunter Hicks Crawford Boyd Mason Warren
  Dixon Ramsey Palmer Black Fuller Holt Burke Lane Weaver Shaw Rice Dunn Hart Pierce`);
const UK_M = w(`Oliver George Arthur Noah Muhammad Leo Harry Oscar Archie Jack Henry Charlie Freddie Theo Thomas James William
  Alfie Joshua Daniel David Paul Mark Andrew Richard Stephen Peter John Christopher Matthew Ian Simon Gareth Craig Liam Callum
  Ryan Lewis Jamie Rhys Alistair Graham Neil Martin Robert Edward`);
const UK_F = w(`Olivia Amelia Isla Ava Ivy Freya Lily Florence Mia Willow Rosie Sophia Isabella Grace Poppy Evie Emily Charlotte
  Jessica Lucy Sophie Hannah Chloe Holly Megan Rebecca Sarah Emma Laura Claire Helen Karen Susan Joanne Nicola Gemma Kirsty
  Rachel Victoria Eleanor Harriet Imogen Alice Fiona Jane`);
const FR_M = w(`Gabriel Louis Raphaël Jules Adam Lucas Léo Hugo Arthur Nathan Thomas Nicolas Julien Maxime Antoine Alexandre
  Pierre Romain Mathieu Guillaume Jean Philippe Michel Alain Patrick François Laurent Christophe Sébastien Olivier Théo Paul
  Victor Baptiste Clément Étienne`);
const FR_F = w(`Jade Louise Emma Alice Ambre Lina Rose Chloé Léa Manon Camille Inès Juliette Sarah Marie Anne Isabelle Nathalie
  Sophie Catherine Sylvie Christine Céline Julie Aurélie Émilie Élodie Mathilde Margaux Pauline Charlotte Clémence Lucie Océane
  Zoé Valérie`);
const AR_M = w(`Mohammed Ahmed Ali Omar Youssef Khalid Hassan Hussein Ibrahim Abdullah Mahmoud Mustafa Karim Tariq Samir Fadi
  Rami Ziad Bilal Hamza Adam Yasser Nabil Walid Faisal Majid Saeed Salem Sami Jamal`);
const AR_F = w(`Fatima Aisha Maryam Zainab Nour Layla Salma Hala Rania Huda Amira Yasmin Dina Lina Reem Sara Hanan Mona Noura
  Leen Jana Malak Rana Samira Laila Basma Najla Ghada Khadija`);
const NORDIC_M = w(`Lars Erik Anders Johan Per Nils Karl Olof Magnus Henrik Mikael Jonas Fredrik Oskar William Liam Lucas Hugo
  Elias Noah Alexander Emil Axel Viktor Filip Isak Ole Bjørn Knut Sven Gunnar Rasmus Mads Jens Søren Kasper Mathias Sander Håkon`);
const NORDIC_F = w(`Anna Maria Karin Sara Emma Ida Elin Linnea Maja Alice Ella Wilma Ebba Astrid Freja Saga Agnes Ingrid Kristin
  Hanna Nora Sofie Mette Line Camilla Sigrid Solveig Liv Silje Ingeborg Tove Birgitta Margareta Helena Johanna Malin Frida Klara`);

const P: Record<string, Pool> = {};
const def = (id: string, m: string[], f: string[], s: string[], fem?: (s: string) => string) => (P[id] = { id, m, f, s, fem });

def('us', US_M, US_F, US_S);
def('usmw', US_M, US_F, w(`Schmidt Meyer Schultz Hoffman Becker Wagner Krueger Schneider Koch Bauer Fischer Klein Wolf Zimmerman
  Hansen Olson Larson Nelson Johnson Anderson Peterson Swanson Lindquist Carlson Erickson Christensen Jorgensen Kuhn Vogel
  Hartman Lange Weber Huber Keller Brandt Dvorak Novak Mueller Schroeder Bergman Halvorson Sorensen Miller Smith Thompson
  Hughes Brown Jones Davis Wilson Moore Taylor Martin Kramer Hinrichs Petersen Ruess Meier Stoltenberg Lenz Freese`));
def('usne', US_M, US_F, w(`Murphy Sullivan Kelly O'Brien Walsh Ryan Doherty Flynn Callahan Russo Romano Esposito Rossi Marino
  DeLuca Ricci Costa Caruso Bianchi Smith Johnson Brown Davis Miller Wilson Clark Lewis Walker Hall Allen Young King Wright
  Scott Green Baker Adams Nelson Hill Campbell Mitchell Roberts Carter Phillips Evans Cohen Levine Kaplan Goldberg Shapiro`));
def('uk', UK_M, UK_F, w(`Smith Jones Williams Taylor Brown Davies Evans Wilson Thomas Johnson Roberts Robinson Thompson Wright
  Walker White Edwards Hughes Green Hall Lewis Harris Clarke Patel Jackson Wood Turner Martin Cooper Hill Ward Morris Moore
  Clark Lee King Baker Harrison Morgan Allen James Scott Phillips Watson Davis Parker Price Bennett Young Griffiths Mitchell
  Kelly Cook Carter Richardson Bailey Collins Bell Shaw Murphy Miller Cox Richards Khan Marshall Anderson Simpson Ellis
  Adams Wilkinson Foster Chapman Powell Webb Rogers Gray Mason Hunt Campbell Matthews Owen Palmer Holmes Mills Barnes Knight
  Lloyd Butler Russell Barker Fisher Stevens Jenkins Murray Dixon Harvey`));
def('ie', w(`Jack James Noah Conor Seán Daniel Fionn Cillian Darragh Oisín Patrick Michael John Liam Ciarán Cian Aidan Rory
  Eoin Niall Declan Brendan Kevin Colm Dónal Ronan Shane Barry Paddy Tadhg Diarmuid Fergal Eamon Kieran Owen`),
  w(`Emily Grace Fiadh Sophie Hannah Amelia Ava Ellie Éabha Lucy Aoife Saoirse Siobhán Niamh Ciara Caoimhe Róisín Orla
  Sinéad Áine Clodagh Deirdre Mary Bridget Maeve Gráinne Aisling Nuala Sorcha Méabh Ailbhe Clíodhna Laura Sarah Kate`),
  w(`Murphy Kelly O'Sullivan Walsh Smith O'Brien Byrne Ryan O'Connor O'Neill O'Reilly Doyle McCarthy Gallagher O'Doherty
  Kennedy Lynch Murray Quinn Moore McLoughlin O'Carroll Connolly Daly O'Connell Dunne Brennan Burke Collins Campbell Clarke
  Hughes Fitzgerald Maguire Nolan Flynn O'Callaghan O'Donnell Duffy O'Mahony Boyle Healy O'Shea Sweeney Hayes Kavanagh Power
  McGrath Moran Brady Casey Foley Fitzpatrick O'Leary Donnelly Regan Donovan Burns Flanagan Barry Kenny Sheehan Whelan
  Lyons Higgins Cullen Keane Maher McKenna Hogan O'Keeffe McNamara O'Rourke Buckley O'Dwyer`));
def('fr', FR_M, FR_F, w(`Martin Bernard Thomas Petit Robert Richard Durand Dubois Moreau Laurent Simon Michel Lefebvre Leroy Roux
  David Bertrand Morel Fournier Girard Bonnet Dupont Lambert Fontaine Rousseau Vincent Muller Lefèvre Faure André Mercier
  Blanc Guérin Boyer Garnier Chevalier François Legrand Gauthier Garcia Perrin Robin Clément Morin Nicolas Henry Roussel
  Mathieu Gautier Masson`));
def('qc', FR_M, FR_F, w(`Tremblay Gagnon Roy Côté Bouchard Gauthier Morin Lavoie Fortin Gagné Ouellet Pelletier Bélanger
  Lévesque Bergeron Leblanc Paquette Girard Simard Boucher Caron Beaulieu Cloutier Dubé Poirier Fournier Lapointe Leclerc
  Lefebvre Poulin Thibault St-Pierre Nadeau Martin Landry Martel Bédard Grenier Lessard Bernier Richard Michaud Hébert
  Desjardins Couture Turcotte`));
def('de', w(`Noah Ben Paul Leon Finn Elias Felix Lukas Jonas Luis Maximilian Henry Emil Theo Matteo Thomas Michael Andreas
  Stefan Christian Markus Peter Wolfgang Klaus Jürgen Frank Uwe Dieter Tobias Florian Sebastian Jan Tim Niklas Moritz Jakob
  Philipp Daniel Alexander`),
  w(`Emilia Mia Sophia Hannah Emma Lina Mila Ella Lea Clara Marie Lena Anna Laura Julia Katharina Sarah Lisa Johanna Sabine
  Petra Monika Andrea Claudia Susanne Ursula Karin Birgit Nicole Stefanie Martina Jana Sandra Franziska Charlotte Greta
  Leonie Paula Frieda`),
  w(`Müller Schmidt Schneider Fischer Weber Meyer Wagner Becker Schulz Hoffmann Schäfer Koch Bauer Richter Klein Wolf
  Schröder Neumann Schwarz Zimmermann Braun Krüger Hofmann Hartmann Lange Schmitt Werner Schmitz Krause Meier Lehmann Schmid
  Schulze Maier Köhler Herrmann König Walter Mayer Huber Kaiser Fuchs Peters Lang Scholz Möller Weiß Jung Hahn Vogel`));
def('nl', w(`Noah Sem Liam Lucas Daan Finn Levi Luuk Mees James Milan Bram Thijs Jesse Ruben Lars Tim Tom Sander Jeroen Pieter
  Jan Kees Henk Willem Dirk Bas Joost Maarten Wouter Niels Stijn Koen Gijs Hidde`),
  w(`Emma Julia Mila Tess Sophie Zoë Sara Nora Yara Eva Lotte Liv Fenna Saar Noor Anna Lieke Femke Iris Sanne Anouk Lisa
  Esther Marieke Ingrid Annemiek Karin Petra Mirjam Wilma Nienke Ilse Floor Roos Maud`),
  w(`de_Jong Jansen de_Vries van_den_Berg van_Dijk Bakker Janssen Visser Smit Meijer de_Boer Mulder de_Groot Bos Vos Peters
  Hendriks van_Leeuwen Dekker Brouwer de_Wit Dijkstra Smits de_Graaf van_der_Meer van_der_Linden Kok Jacobs de_Haan
  Vermeulen van_den_Heuvel van_der_Veen van_den_Broek de_Bruijn van_der_Heijden Schouten van_Beek Willems van_Wijk Verhoeven
  Hoekstra Koster Prins Huisman Peeters Maes Claes Wouters Goossens`));
def('it', w(`Leonardo Francesco Alessandro Lorenzo Mattia Tommaso Gabriele Andrea Riccardo Edoardo Matteo Giuseppe Antonio
  Giovanni Marco Luca Paolo Roberto Stefano Davide Simone Federico Fabio Massimo Salvatore Vincenzo Pietro Alberto Daniele
  Michele Enrico Claudio Sergio Mario Franco`),
  w(`Sofia Aurora Giulia Ginevra Alice Beatrice Emma Giorgia Vittoria Martina Chiara Francesca Sara Anna Elena Valentina
  Federica Alessandra Silvia Laura Paola Maria Giovanna Rosa Teresa Lucia Elisa Roberta Monica Cristina Serena Ilaria Marta
  Noemi Greta`),
  w(`Rossi Russo Ferrari Esposito Bianchi Romano Colombo Ricci Marino Greco Bruno Gallo Conti De_Luca Mancini Costa Giordano
  Rizzo Lombardi Moretti Barbieri Fontana Santoro Mariani Rinaldi Caruso Ferrara Galli Martini Leone Longo Gentile
  Martinelli Vitale Lombardo Serra Coppola De_Santis D'Angelo Marchetti Parisi Villa Conte Ferraro Ferri Fabbri Bianco
  Marini Grasso Valentini`));
def('es', w(`Hugo Martín Lucas Mateo Leo Daniel Alejandro Pablo Manuel Álvaro Adrián David Mario Diego Javier Sergio Carlos
  Jorge Antonio José Francisco Juan Miguel Rafael Pedro Ángel Fernando Luis Iván Marcos Raúl Rubén Enrique Gonzalo Íñigo`),
  w(`Lucía Sofía Martina María Julia Paula Valeria Emma Daniela Carla Alba Noa Claudia Sara Carmen Ana Isabel Laura Marta
  Cristina Elena Pilar Rosa Lola Irene Nerea Andrea Beatriz Silvia Raquel Patricia Teresa Inés Ainhoa`),
  w(`García Fernández González Rodríguez López Martínez Sánchez Pérez Gómez Martín Jiménez Ruiz Hernández Díaz Moreno Muñoz
  Álvarez Romero Alonso Gutiérrez Navarro Torres Domínguez Vázquez Ramos Gil Ramírez Serrano Blanco Molina Morales Suárez
  Ortega Delgado Castro Ortiz Rubio Marín Sanz Iglesias Medina Garrido Cortés Castillo Santos Lozano Guerrero Cano Prieto`));
def('mx', w(`José Juan Luis Carlos Jorge Miguel Alejandro Francisco Antonio Pedro Manuel Jesús Ricardo Fernando Diego Santiago
  Mateo Sebastián Emiliano Daniel Andrés Javier Eduardo Rafael Roberto Héctor Raúl Óscar Arturo Ángel Gabriel Iker
  Leonardo Matías Alonso`),
  w(`María Guadalupe Ana Sofía Valentina Camila Ximena Fernanda Daniela Mariana Gabriela Lucía Isabella Regina Paula Andrea
  Alejandra Verónica Patricia Rosa Carmen Laura Adriana Claudia Elena Juana Luisa Natalia Victoria Renata Valeria Jimena
  Diana Paola Teresa`),
  w(`García Hernández Martínez López González Rodríguez Pérez Sánchez Ramírez Cruz Flores Gómez Morales Vázquez Reyes
  Jiménez Torres Díaz Gutiérrez Ruiz Mendoza Aguilar Ortiz Moreno Castillo Romero Álvarez Méndez Chávez Rivera Juárez Ramos
  Domínguez Herrera Medina Castro Vargas Guzmán Velázquez Rojas Salazar Silva Navarro Delgado Ortega Contreras Núñez Soto`));
def('pt', w(`João Francisco Santiago Afonso Tomás Duarte Rodrigo Martim Gonçalo Miguel Pedro Tiago Diogo Rafael Gabriel
  Lucas Salvador Guilherme Simão Vasco Rui Paulo Nuno Luís Manuel José António Carlos Jorge Ricardo Bruno André Hugo`),
  w(`Maria Leonor Matilde Beatriz Carolina Mariana Ana Inês Alice Francisca Margarida Sofia Clara Lara Joana Rita Catarina
  Marta Teresa Helena Isabel Sara Patrícia Cristina Sandra Fernanda Raquel Luísa Filipa Madalena Benedita Laura Daniela`),
  w(`Silva Santos Ferreira Pereira Oliveira Costa Rodrigues Martins Jesus Sousa Fernandes Gonçalves Gomes Lopes Marques
  Alves Almeida Ribeiro Pinto Carvalho Teixeira Moreira Correia Mendes Nunes Soares Vieira Monteiro Cardoso Rocha Neves
  Coelho Cruz Cunha Pires Ramos Reis Simões Antunes Matos Fonseca Machado Araújo Barbosa Tavares Lourenço Castro`));
def('br', w(`Miguel Arthur Gael Heitor Theo Davi Gabriel Bernardo Samuel João Pedro Lucas Rafael Matheus Gustavo Felipe
  Guilherme Enzo Leonardo Thiago Bruno Rodrigo Carlos Paulo Marcos Luiz Antônio José Francisco Fernando Diego Vinícius Caio
  Otávio Eduardo Henrique`),
  w(`Helena Alice Laura Maria Valentina Heloísa Sophia Isabella Manuela Júlia Luiza Beatriz Mariana Ana Gabriela Larissa
  Camila Fernanda Letícia Amanda Bruna Juliana Patrícia Aline Vanessa Débora Adriana Cláudia Sandra Lúcia Rafaela Bianca
  Yasmin Lívia Clara Cecília`),
  w(`Silva Santos Oliveira Souza Rodrigues Ferreira Alves Pereira Lima Gomes Costa Ribeiro Martins Carvalho Almeida Lopes
  Soares Fernandes Vieira Barbosa Rocha Dias Nascimento Andrade Moreira Nunes Marques Machado Mendes Freitas Cardoso Ramos
  Gonçalves Santana Teixeira Araújo Moura Batista Correia Cavalcanti Monteiro`));
def('se', NORDIC_M, NORDIC_F, w(`Andersson Johansson Karlsson Nilsson Eriksson Larsson Olsson Persson Svensson Gustafsson
  Pettersson Jonsson Jansson Hansson Bengtsson Lindberg Lindström Lindqvist Lindgren Berg Bergström Axelsson Lundberg
  Lundgren Jakobsson Sandberg Mattsson Forsberg Sjöberg Wallin Engström Eklund Danielsson Lundin Håkansson Björk Holm`));
def('no', NORDIC_M, NORDIC_F, w(`Hansen Johansen Olsen Larsen Andersen Pedersen Nilsen Kristiansen Jensen Karlsen Johnsen
  Pettersen Eriksen Berg Haugen Hagen Johannessen Andreassen Jacobsen Dahl Jørgensen Halvorsen Henriksen Lund Sørensen Moen
  Gundersen Iversen Strand Solberg Svendsen Eide Knutsen Martinsen Paulsen Bakken Kristoffersen Mathisen Lie Amundsen`));
def('dk', NORDIC_M, NORDIC_F, w(`Nielsen Jensen Hansen Pedersen Andersen Christensen Larsen Sørensen Rasmussen Jørgensen
  Petersen Madsen Kristensen Olsen Thomsen Christiansen Poulsen Johansen Møller Mortensen Knudsen Jakobsen Mikkelsen
  Frederiksen Laursen Henriksen Lund Schmidt Eriksen Holm Kristiansen Clausen Simonsen Svendsen Andreasen Iversen Jeppesen`));
def('is', w('Jón Sigurður Guðmundur Gunnar Ólafur Einar Kristján Magnús Stefán Jóhann Aron Alexander Viktor'),
  w('Guðrún Anna Kristín Sigríður Margrét Helga Sigrún Ingibjörg Jóhanna María Katrín Embla Sara'),
  w('Jónsson Sigurðsson Guðmundsson Gunnarsson Ólafsson Einarsson Kristjánsson Magnússon Stefánsson Jóhannsson Björnsson Árnason'),
  icelandic);
def('fi', w(`Juhani Johannes Mikael Olavi Onni Elias Eino Väinö Leo Oliver Eetu Aleksi Antti Mikko Jukka Matti Timo Pekka
  Kari Jari Petri Janne Sami Ville Tuomas Lauri Joonas Juho Niko Teemu Heikki Markku Ilkka Veikko Toni`),
  w(`Maria Sofia Aino Olivia Helmi Ellen Aada Emilia Venla Lilja Anna Helena Johanna Kaarina Tuula Sari Päivi Riitta Pirjo
  Anne Minna Kirsi Hanna Laura Jenni Satu Sanna Elina Katja Noora Marjatta Liisa Leena Eveliina Iida`),
  w(`Korhonen Virtanen Mäkinen Nieminen Mäkelä Hämäläinen Laine Heikkinen Koskinen Järvinen Lehtonen Lehtinen Saarinen
  Salminen Heinonen Niemi Heikkilä Kinnunen Salonen Turunen Salo Laitinen Tuominen Rantanen Karjalainen Jokinen Mattila
  Savolainen Lahtinen Ahonen Hiltunen Leinonen Kallio Miettinen`));
def('ee', w('Andres Jaan Mart Toomas Rasmus Martin Markus Robin Kristjan Tõnu Rein Priit Siim Karl Oliver'),
  w('Kadri Mari Anu Liis Kristiina Maria Laura Sofia Eliise Triin Kati Piret Marika Helen Sandra'),
  w('Tamm Saar Sepp Mägi Kask Kukk Rebane Ilves Pärn Koppel Lepik Oja Kuusk Raudsepp Vaher Lepp Kallas Luik Kaasik Teder'));
def('lv', w('Jānis Andris Mārtiņš Edgars Kārlis Roberts Artūrs Aivars Juris Pēteris Ričards Gints Raivis Toms'),
  w('Anna Kristīne Laura Elīna Ilze Inese Līga Anita Dace Sandra Marta Sofija Evelīna Zane'),
  w('Bērziņš Kalniņš Ozoliņš Jansons Liepiņš Krūmiņš Balodis Eglītis Zariņš Pētersons Vītols Kļaviņš Ozols Siliņš Lācis'),
  latvian);
def('lt', w('Jonas Tomas Mantas Lukas Matas Darius Andrius Paulius Vytautas Mindaugas Gintaras Rokas Domantas Algirdas'),
  w('Ona Rūta Eglė Lina Jurgita Gabija Emilija Austėja Inga Kristina Ieva Kotryna Rasa Vaida'),
  w(`Kazlauskas Jankauskas Petrauskas Stankevičius Vasiliauskas Žukauskas Butkus Paulauskas Urbonas Kavaliauskas Ramanauskas
  Navickas Pocius Savickas Rimkus Baranauskas Lukoševičius Kairys`), lithuanian);
def('pl', w(`Jan Antoni Aleksander Franciszek Nikodem Szymon Filip Jakub Kacper Piotr Krzysztof Andrzej Tomasz Paweł Michał
  Marcin Grzegorz Józef Marek Adam Łukasz Zbigniew Jerzy Tadeusz Mateusz Dariusz Mariusz Wojciech Ryszard Kazimierz Henryk
  Stanisław Dawid Bartosz Kamil Maciej`),
  w(`Anna Maria Katarzyna Małgorzata Agnieszka Barbara Ewa Krystyna Elżbieta Magdalena Joanna Zofia Aleksandra Monika Teresa
  Danuta Natalia Julia Karolina Marta Beata Dorota Halina Jadwiga Hanna Zuzanna Maja Lena Alicja Oliwia Wiktoria Iwona
  Grażyna Renata Paulina`),
  w(`Nowak Kowalski Wiśniewski Wójcik Kowalczyk Kamiński Lewandowski Zieliński Szymański Woźniak Dąbrowski Kozłowski
  Jankowski Mazur Wojciechowski Kwiatkowski Krawczyk Kaczmarek Piotrowski Grabowski Zając Pawłowski Michalski Król Wieczorek
  Jabłoński Wróbel Nowakowski Majewski Olszewski Stępień Malinowski Jaworski Adamczyk Dudek Nowicki Pawlak Górski
  Witkowski Walczak`), slavic);
def('cz', w(`Jakub Jan Tomáš Matyáš Adam Filip Vojtěch Lukáš Martin Petr Josef Pavel Jiří Jaroslav Miroslav Zdeněk František
  Václav Karel Michal David Ondřej Marek Milan Vladimír Stanislav Libor Radek Roman Daniel`),
  w(`Eliška Anna Adéla Tereza Sofie Viktorie Ema Karolína Natálie Kristýna Jana Marie Eva Hana Lenka Kateřina Lucie Věra
  Alena Petra Martina Jaroslava Veronika Michaela Zdeňka Ludmila Helena Markéta Barbora Klára`),
  w(`Novák Svoboda Novotný Dvořák Černý Procházka Kučera Veselý Horák Němec Marek Pospíšil Pokorný Hájek Král Jelínek
  Růžička Beneš Fiala Sedláček Doležal Zeman Kolář Navrátil Čermák Urban Blažek Kříž Kovář`), czech);
def('hu', w(`Bence Máté Levente Dominik Ádám Balázs Dániel Gergely Péter László István József Zoltán Sándor Gábor Ferenc
  Attila Tamás Zsolt Csaba Tibor András Lajos Miklós Norbert`),
  w(`Hanna Anna Zoé Léna Luca Emma Boglárka Lili Mária Erzsébet Katalin Ilona Éva Zsuzsanna Andrea Krisztina Judit Ágnes
  Erika Márta Edit Eszter Réka Viktória Nikolett`),
  w(`Nagy Kovács Tóth Szabó Horváth Varga Kiss Molnár Németh Farkas Balogh Papp Takács Juhász Lakatos Mészáros Oláh Simon
  Rácz Fekete Szilágyi Török Fehér Balázs Gál Kis Szűcs Kocsis Pintér`));
def('ro', w(`Andrei Alexandru Ionuț Mihai Gabriel Ștefan Florin Adrian Cristian Daniel Marian Constantin Ion Gheorghe Vasile
  Nicolae Bogdan Răzvan Vlad Radu Cosmin Dragoș Lucian Sorin Ciprian`),
  w(`Maria Elena Ioana Andreea Ana Mihaela Alexandra Cristina Gabriela Daniela Florentina Georgiana Raluca Roxana Simona
  Diana Alina Irina Larisa Bianca Teodora Sofia Antonia Iulia Carmen`),
  w(`Popa Popescu Pop Radu Dumitru Stan Stoica Gheorghe Matei Ciobanu Ionescu Rusu Mihai Constantin Munteanu Marin Lazăr
  Florea Moldovan Tudor Dinu Ilie Barbu Nistor Mocanu Cristea Toma Ene Dobre Avram`));
def('hr', w(`Marko Luka Ivan Nikola Stefan Filip Petar Milan Dragan Zoran Goran Dejan Aleksandar Miloš Nemanja Josip Ante
  Tomislav Damir Davor Emir Adnan`),
  w(`Ana Marija Milica Jelena Ivana Sara Katarina Maja Nina Snežana Dragana Mirjana Vesna Tamara Petra Lucija Mia Iva
  Jovana Ljiljana Amra Lejla`),
  w(`Horvat Kovačević Babić Marić Jurić Novak Kovačić Knežević Vuković Marković Petrović Jovanović Nikolić Ilić Đorđević
  Pavlović Stojanović Popović Hodžić Hadžić Begić Delić Krajnc Zupan Kos`));
def('bg', w('Georgi Ivan Dimitar Nikolay Petar Hristo Stoyan Todor Vasil Aleksandar Martin Viktor Kaloyan Boris'),
  w('Maria Ivanka Elena Yordanka Petya Desislava Gergana Teodora Viktoria Radka Nikol Raya Vesela Galina'),
  w('Ivanov Georgiev Dimitrov Petrov Nikolov Hristov Stoyanov Todorov Iliev Vasilev Angelov Atanasov Petkov Kolev Yordanov'),
  russian);
def('al', w('Arben Besnik Ardit Driton Gentian Ilir Klodian Luan Erion Fatos Arion Dardan Agon Blerim'),
  w('Arta Blerta Drita Elira Fjolla Jeta Teuta Vjosa Albana Mirela Ardita Besa Era Lule'),
  w('Hoxha Shehu Gashi Krasniqi Berisha Kola Leka Dervishi Çela Basha Morina Kelmendi Hasani Rama Bytyqi'));
def('gr', w(`Georgios Ioannis Konstantinos Dimitrios Nikolaos Panagiotis Vasileios Christos Athanasios Michail Evangelos
  Spyridon Antonios Anastasios Theodoros Emmanouil Ilias Alexandros Stylianos Petros`),
  w(`Maria Eleni Aikaterini Vasiliki Sofia Angeliki Georgia Dimitra Konstantina Paraskevi Anastasia Ioanna Christina
  Evangelia Panagiota Kyriaki Despoina Theodora Eirini Athina`),
  w(`Papadopoulos Papadakis Georgiou Oikonomou Papanikolaou Vasileiou Nikolaidis Dimitriou Konstantinidis Karagiannis
  Ioannou Pappas Makris Alexiou Antoniou Christodoulou Theodorou Papageorgiou Athanasiou Panagiotopoulos Michailidis
  Georgiadis Vlachos Angelopoulos Stavropoulos Dimopoulos Kostopoulos Lamprou Karalis`), greek);
def('ru', w(`Aleksandr Dmitry Maksim Sergey Andrey Alexey Artyom Ilya Kirill Mikhail Nikita Matvey Roman Yegor Ivan
  Vladimir Nikolai Pavel Oleg Yuri Igor Viktor Anatoly Konstantin Denis Evgeny Vadim Timur Gleb Lev`),
  w(`Anastasia Maria Daria Anna Elizaveta Polina Viktoria Ekaterina Sofia Alexandra Olga Tatiana Natalia Irina Svetlana
  Elena Yulia Marina Galina Lyudmila Nadezhda Valentina Ksenia Alina Vera Larisa Oksana Veronika Yana Kristina`),
  w(`Ivanov Smirnov Kuznetsov Popov Vasiliev Petrov Sokolov Mikhailov Novikov Fyodorov Morozov Volkov Alekseev Lebedev
  Semyonov Yegorov Pavlov Kozlov Stepanov Nikolaev Orlov Andreev Makarov Nikitin Zakharov Zaitsev Solovyov Borisov Yakovlev
  Grigoriev Romanov Vorobyov Sergeyev Kuzmin Frolov Alexandrov Dmitriev Korolev Gusev Kiselev`), russian);
def('ua', w(`Oleksandr Andriy Serhiy Volodymyr Mykola Ivan Vasyl Yuriy Petro Dmytro Oleh Bohdan Taras Maksym Artem Vitaliy
  Ihor Roman Mykhailo Yaroslav Ostap Denys Viktor Pavlo Anatoliy`),
  w(`Olena Nataliya Tetyana Oksana Iryna Svitlana Halyna Mariya Kateryna Yuliya Anna Lyudmyla Nadiya Olha Viktoriya Daryna
  Sofiya Anastasiya Khrystyna Solomiya Yaryna Zlata Valentyna Larysa Inna`),
  w(`Melnyk Shevchenko Boyko Kovalenko Bondarenko Tkachenko Kovalchuk Kravchenko Oliynyk Shevchuk Koval Polishchuk Bondar
  Tkachuk Moroz Marchenko Lysenko Rudenko Savchenko Petrenko Klymenko Pavlenko Kravchuk Kuzmenko Ponomarenko Savchuk
  Vasylenko Levchenko Kharchenko Karpenko Yurchenko Ivanenko Hrytsenko Panchenko Sydorenko`));
def('ge', w('Giorgi Davit Levan Nikoloz Irakli Luka Zurab Lasha Tornike Giga Saba Sandro'),
  w('Nino Mariam Ana Tamar Eka Salome Natia Ketevan Elene Nana Mariami Teona'),
  w('Beridze Kapanadze Gelashvili Maisuradze Giorgadze Lomidze Tsiklauri Bolkvadze Kvaratskhelia Nozadze Abashidze Japaridze'));
def('am', w('Aram Armen Davit Hayk Narek Tigran Gor Arman Vahe Karen Arsen Levon'),
  w('Ani Anahit Mariam Lilit Nare Gayane Armine Hasmik Sona Tatevik Mane Lusine'),
  w('Grigoryan Harutyunyan Sargsyan Hovhannisyan Khachatryan Hakobyan Vardanyan Petrosyan Gevorgyan Karapetyan Mkrtchyan Ghazaryan'));
def('az', w('Elvin Rashad Kamran Tural Orkhan Farid Elchin Ramil Nijat Anar Ali Huseyn'),
  w('Aysel Gunel Leyla Nigar Sevinj Aynur Lala Narmin Ulviyya Gunay Fidan Zahra'),
  w('Mammadov Aliyev Hasanov Huseynov Guliyev Ismayilov Abbasov Jafarov Rzayev Babayev Suleymanov Mustafayev'), russian);
def('kz', w('Nursultan Arman Daniyar Yerlan Azamat Askar Timur Bauyrzhan Nurlan Serik Alikhan Rustam Sanjar Bobur'),
  w('Aigerim Dana Aruzhan Madina Gulnara Saule Zhanar Ainur Asel Dinara Malika Nilufar Zarina Kamila'),
  w('Akhmetov Omarov Abdrakhmanov Suleimenov Iskakov Nurlanov Kassymov Bekov Karimov Rakhimov Yusupov Tashkentov Ergashev Saidov'),
  russian);
def('tr', w(`Mehmet Mustafa Ahmet Ali Hüseyin Hasan İbrahim İsmail Osman Yusuf Murat Ömer Ramazan Halil Süleyman Abdullah
  Mahmut Recep Emre Burak Eymen Mert Can Kerem Emir Arda Efe Barış Serkan`),
  w(`Fatma Ayşe Emine Hatice Zeynep Elif Meryem Şerife Zehra Sultan Hanife Merve Havva Zeliha Esra Fadime Özlem Hülya
  Yasemin Leyla Ebru Defne Asel Eylül Nehir Azra Ecrin Büşra Selin Derya`),
  w(`Yılmaz Kaya Demir Şahin Çelik Yıldız Yıldırım Öztürk Aydın Özdemir Arslan Doğan Kılıç Aslan Çetin Kara Koç Kurt Özkan
  Şimşek Polat Özcan Korkmaz Çakır Erdoğan Yavuz Can Acar Şen Aktaş Güler Yalçın Güneş Bozkurt Bulut`));
def('ar', AR_M, AR_F, w(`Al-Ahmad Haddad Khalil Hassan Hussein Ibrahim Mansour Nasser Saleh Youssef Abdallah Darwish Hamdan
  Farah Qasim Suleiman Aziz Bakr Al-Masri Al-Khatib Al-Hashimi Al-Najjar Al-Sayed Othman Rahman Shaheen Zayed Al-Amin
  Barakat Salem Issa Habib Karam Nassar Al-Otaibi Al-Qahtani Al-Shammari Al-Dosari Al-Harbi`));
def('ma', AR_M, AR_F, w(`Benali El_Amrani Bennani Alaoui Idrissi Tazi Berrada Chraibi Haddad Bouzid Belkacem Mansouri Saidi
  Benmoussa Ziani Hamidi Brahimi Cherif Mebarki Bouaziz Trabelsi Ben_Salah Jebali Gharbi Ayari Amrani El_Idrissi Benjelloun`));
def('fa', w(`Mohammad Ali Hossein Reza Mehdi Amir Hamid Saeed Mohsen Majid Mostafa Hassan Javad Abbas Mahdi Arash Babak
  Dariush Kian Parsa Aria Farhad Kourosh Behzad Navid`),
  w(`Fatemeh Zahra Maryam Zeinab Sara Narges Leila Mahsa Shirin Nasrin Parisa Roya Setareh Yasaman Niloufar Ladan Shabnam
  Mina Haleh Azadeh Elham Samira Forough Golnaz Parvaneh`),
  w(`Mohammadi Hosseini Ahmadi Rezaei Moradi Karimi Jafari Rahimi Hashemi Mousavi Sadeghi Ghasemi Heidari Rostami Salehi
  Kazemi Bagheri Nouri Tehrani Shirazi Esfahani Amini Abbasi Azizi Ebrahimi Najafi Kiani Farahani Akbari Ansari`));
def('he', w('David Moshe Yosef Avraham Yaakov Daniel Ariel Itai Noam Omer Yonatan Eitan Amit Uri Ido Lior Guy Tomer Yehuda Nadav Ron Asaf Gilad'),
  w('Noa Tamar Shira Maya Yael Michal Avigail Talia Hila Noga Rivka Sarah Leah Rachel Esther Miriam Hadas Efrat Adi Inbar Liat Keren Dana'),
  w(`Cohen Levi Mizrahi Peretz Biton Dahan Avraham Friedman Malka Azoulay Katz Yosef David Amar Ohana Hadad Gabay Ben-David
  Shapiro Klein Ashkenazi Rosenberg Goldberg Weiss Ben-Haim Shalom Segal`));
def('in', w(`Aarav Vivaan Aditya Vihaan Arjun Sai Reyansh Krishna Ishaan Rohan Rahul Amit Rajesh Suresh Ramesh Sanjay Vijay
  Anil Sunil Manoj Deepak Ravi Ashok Arun Karan Nikhil Pranav Siddharth Varun Harsh Abhishek Ankit Gaurav Vikram Mohan`),
  w(`Saanvi Aanya Aadhya Ananya Pari Diya Myra Ira Anika Priya Pooja Neha Sunita Anita Kavita Lakshmi Meena Rekha Deepa
  Sneha Divya Shreya Kavya Isha Riya Nisha Swati Asha Geeta Sita Radha Shalini Anjali Aishwarya`),
  w(`Sharma Verma Gupta Singh Kumar Patel Shah Mehta Iyer Nair Reddy Rao Joshi Desai Chopra Kapoor Malhotra Agarwal Banerjee
  Chatterjee Mukherjee Das Bose Pillai Menon Yadav Mishra Pandey Tiwari Chauhan Jain Bhatt Kulkarni Patil Naidu Choudhury
  Saxena Srivastava Thakur Ghosh`));
def('pk', w(`Muhammad Ahmed Ali Hassan Hussain Usman Bilal Imran Faisal Kamran Zeeshan Asad Hamza Umar Saad Shahid Tariq
  Waqas Adnan Fahad Rizwan Junaid Naveed Salman Arslan`),
  w(`Fatima Ayesha Maryam Zainab Sana Hira Amna Mahnoor Iqra Saima Nadia Rabia Sadia Bushra Farah Asma Huma Mehwish Sobia
  Kiran Zara Anam Javeria Laiba Areeba`),
  w(`Khan Ahmed Ali Hussain Shah Malik Iqbal Qureshi Butt Chaudhry Sheikh Raza Siddiqui Mirza Akhtar Javed Aslam Abbasi
  Anwar Rana Baig Rehman Hashmi Bhatti Awan Niazi Gill Cheema Dar Zaidi`));
def('bd', w(`Mohammad Abdul Rahim Karim Hasan Rafiq Kamal Jamal Shafiq Arif Sajid Tanvir Imran Fahim Nayeem Rakib Sakib
  Tamim Rashed Shahriar Habib Anis Sohel Mahmud`),
  w(`Fatema Nusrat Sumaiya Tasnim Farzana Shirin Rokeya Nasima Salma Sharmin Taslima Shahnaz Ayesha Jannat Sadia Mim Lamia
  Nafisa Tahmina Rahima Sabina Ruma Moushumi Afroza Rupa`),
  w(`Rahman Hossain Islam Uddin Ahmed Akter Begum Khatun Alam Chowdhury Sarkar Mia Haque Karim Ali Biswas Das Mondal
  Sheikh Talukder Bhuiyan Khan Siddique Kabir Miah`));
def('cn', w(`Wei Hao Jun Lei Yang Jie Tao Ming Qiang Peng Bo Chao Hui Xin Yu Yi Zhen Long Gang Feng Kai Bin Liang Hong Yong
  Jian Haoran Zihan Yuxuan Junjie Zimo Yichen Haoyu`),
  w(`Fang Jing Li Min Yan Xiu Ying Juan Na Mei Ling Hua Xia Lan Yun Qian Xin Yue Ting Hui Ning Xue Jia Yutong Xinyi Ruoxi
  Yiran Shiyu`),
  w(`Wang Wang Li Li Zhang Zhang Liu Chen Yang Huang Zhao Wu Zhou Xu Sun Ma Zhu Hu Guo He Gao Lin Luo Zheng Liang Xie Song
  Tang Han Feng Deng Cao Peng Zeng Xiao Tian Dong Pan Yuan Cai Jiang Yu Du Ye Cheng Wei Su Ding Ren Lu Shen Yao`));
def('jp', w(`Haruto Sota Yuto Hinata Riku Ren Minato Itsuki Hiroshi Takashi Kenji Daisuke Takumi Yuki Kazuki Shota Ryota
  Kenta Naoki Satoshi Akira Taro Ichiro Makoto Tsubasa Kaito Sho Yusuke Kenichi Masato`),
  w(`Yui Hina Aoi Mei Sakura Himari Rin Yuna Akari Mio Yoko Keiko Yuko Tomoko Akiko Naomi Haruka Misaki Ayaka Nanami Yuka
  Emi Kana Mai Saki Megumi Kaori Noriko Sachiko Yumi`),
  w(`Sato Suzuki Takahashi Tanaka Watanabe Ito Yamamoto Nakamura Kobayashi Kato Yoshida Yamada Sasaki Yamaguchi Matsumoto
  Inoue Kimura Hayashi Shimizu Yamazaki Mori Abe Ikeda Hashimoto Yamashita Ishikawa Nakajima Maeda Fujita Ogawa Goto Okada
  Hasegawa Murakami Kondo Ishii Saito Sakamoto Endo Aoki`));
def('kr', w(`Min-jun Seo-jun Do-yun Ye-jun Si-woo Ha-jun Ji-ho Joon-ho Hyun-woo Ji-hoon Sung-min Dong-hyun Jae-won Young-ho
  Sang-woo Kyung-soo Jin-woo Tae-yang Woo-jin Seung-hyun`),
  w(`Seo-yeon Ha-eun Ji-woo Seo-yun Min-seo Ha-yoon Ji-min Soo-ah Ye-eun Yu-jin Min-ji Eun-ji Hye-jin Su-jin Ji-yeon
  Soo-jin Mi-young Eun-young Jung-eun Hyun-joo`),
  w(`Kim Kim Kim Kim Kim Lee Lee Lee Park Park Choi Jung Kang Cho Yoon Jang Lim Han Oh Seo Shin Kwon Hwang Ahn Song Jeon
  Hong Yoo Ko Moon Yang Son Bae Baek Heo Nam`));
def('vn', w('Minh Huy Khang Bảo Phúc Anh Khoa Nam Long Duy Hùng Dũng Tuấn Hải Sơn Thành Trung Quang Đức Hoàng Hiếu Tâm Vinh Thắng Tú'),
  w('Linh Anh Ngọc Hương Lan Mai Thảo Trang Hà Thu Hạnh Nhung Phương Vy Huyền Uyên Yến Hoa Thủy Dung Chi Nga Quỳnh Tuyết Hằng'),
  w('Nguyễn Nguyễn Nguyễn Nguyễn Nguyễn Nguyễn Nguyễn Trần Trần Trần Lê Lê Lê Phạm Phạm Hoàng Huỳnh Phan Vũ Võ Đặng Bùi Đỗ Hồ Ngô Dương Lý'));
def('th', w(`Somchai Somsak Prasert Surachai Anan Thanakorn Kittisak Chaiwat Narong Wichai Sakda Apichai Nattapong Pongsakorn
  Teerapat Kritsada Chakrit Siriwat Wuttichai`),
  w(`Somying Siriporn Malee Pranee Kanya Nattaya Supaporn Wanida Ratana Sunisa Kanokwan Pimchanok Chutima Arunee Jintana
  Ploy Sudarat Patcharee Waraporn`),
  w(`Saetang Srisuk Wongsawat Chaiyaporn Rattanakorn Boonmee Sukjai Thongdee Kaewmanee Jaidee Somboon Phromma Suwannarat
  Chantharasuk Sirisombat Khamsri Intharasuk Ruangsri Panyawong`));
def('id', w(`Muhammad Ahmad Budi Agus Andi Dedi Rizky Fajar Arif Hendra Eko Joko Bambang Dwi Adi Yusuf Irfan Rudi Wahyu Hadi
  Putra Bayu Dimas Aditya Rahmat`),
  w(`Siti Sri Dewi Nur Putri Ayu Ani Rina Wati Yuni Lestari Indah Fitri Ratna Sari Dian Nurul Intan Kartika Maya Wulan Rahma
  Aisyah Nabila Annisa`),
  w(`Wijaya Saputra Santoso Kusuma Hidayat Setiawan Pratama Nugroho Susanto Gunawan Halim Siregar Nasution Lubis Hutapea
  Simanjuntak Rahman Hakim Syahputra Wibowo Purnomo Hartono Firmansyah Harahap Situmorang`));
def('ph', w(`Jose Juan Mark John Michael Christian Joshua Angelo Carlo Paolo Miguel Rafael Jerome Ramon Jun Rodel Arnel Romeo
  Ronald Jayson Kenneth Jericho Renz Nathaniel Gabriel`),
  w(`Maria Mary_Grace Joy Kristine Jennifer Angelica Princess Rose Michelle Andrea Camille Nicole Jasmine Bea Lourdes Rosalie
  Marites Josephine Cristina Liza Jocelyn Aileen Mae Hazel`),
  w(`Santos Reyes Cruz Bautista Ocampo Garcia Mendoza Torres Tomas Andrada Castillo Flores Villanueva Ramos Castro Rivera
  Aquino Navarro Salazar Mercado Dela_Cruz Del_Rosario Gonzales Lopez Aguilar De_Guzman Pascual Domingo Manalo Soriano`));
def('ng', w(`Chinedu Emeka Oluwaseun Tunde Babajide Ifeanyi Uchenna Chukwudi Musa Ibrahim Abubakar Yusuf Segun Femi Ayodele
  Obinna Nnamdi Ikechukwu Adewale Olumide Godwin Samuel Daniel Emmanuel Victor`),
  w(`Ngozi Chioma Adaeze Amaka Funmilayo Folake Yetunde Aisha Hauwa Zainab Blessing Grace Esther Nkechi Ifeoma Oluwakemi
  Titilayo Bisola Halima Fatima Precious Joy Mercy Chidinma Temitope`),
  w(`Okafor Okeke Eze Nwosu Adeyemi Ogunleye Balogun Abubakar Bello Mohammed Ibrahim Okonkwo Obi Adebayo Afolabi Olawale
  Chukwu Ogundipe Danjuma Usman Lawal Akinola Oyelaran Nwachukwu Onyekachi`));
def('gh', w('Kwame Kofi Kwabena Yaw Kwaku Kojo Kwasi Emmanuel Samuel Daniel Isaac Ebenezer Prince Richard Michael'),
  w('Abena Ama Akosua Efua Adwoa Afua Yaa Esi Akua Grace Mercy Comfort Gifty Patience Joyce'),
  w('Mensah Asante Owusu Boateng Osei Agyeman Appiah Ofori Darko Amoah Acheampong Antwi Addo Tetteh Quaye Ansah Adjei Bonsu Frimpong Opoku'));
def('sn', w('Mamadou Moussa Ibrahima Abdoulaye Ousmane Cheikh Amadou Souleymane Modou Lamine Babacar Aliou Boubacar Seydou Issa'),
  w('Aminata Fatou Mariama Awa Aïssatou Khady Adama Rokhaya Ndeye Coumba Fatoumata Bintou Kadiatou Oumou Astou'),
  w('Diop Ndiaye Fall Sow Diallo Ba Sy Gueye Faye Mbaye Traoré Coulibaly Keita Konaté Cissé Touré Diarra Camara Sall Kane'));
def('cd', w('Jean Pierre Patrick Christian Joseph Emmanuel Serge Didier Fiston Glody Junior Cédric Héritier Blaise Paul'),
  w('Marie Grâce Esther Ruth Chantal Nathalie Béatrice Sarah Divine Merveille Gloria Rachel Jolie Mireille Clarisse'),
  w('Kabila Mbuyi Ilunga Kasongo Tshibangu Mukendi Kalala Banza Ngoy Kabeya Lukusa Mutombo Nzuzi Mbala Ngandu Mwamba Kalonji Tshimanga Eto Mbarga Nkoulou'));
def('ke', w(`John Peter James Joseph David Daniel Samuel Brian Kevin Dennis Collins Emmanuel Kipchoge Otieno Odhiambo Ochieng
  Kamau Mwangi Njoroge Juma Baraka Hamisi Omondi Wanjala Kiprop`),
  w(`Mary Grace Jane Faith Mercy Esther Ann Lucy Joyce Caroline Wanjiku Njeri Akinyi Atieno Achieng Wambui Nyambura Chebet
  Amina Zawadi Neema Rehema Imani Halima`),
  w(`Mwangi Otieno Kamau Kariuki Wanjiru Njoroge Ochieng Odhiambo Kiprono Kipchumba Mutua Kimani Omondi Juma Wafula Barasa
  Onyango Owino Chege Macharia Mohamed Hassan Mollel Massawe Mushi Okello Mugisha Ssemanda Nakato`));
def('et', w('Abebe Dawit Tesfaye Getachew Solomon Yohannes Bekele Mulugeta Girma Haile Alemu Tadesse Kebede Yared Biniam'),
  w('Tigist Hirut Meseret Selam Almaz Bethlehem Mekdes Hanna Liya Eden Saba Rahel Aster Senait Frehiwot'),
  w('Tadesse Bekele Haile Alemu Kebede Girma Tesfaye Mengistu Wolde Gebre Assefa Desta Negash Abate Lemma'));
def('so', w('Mohamed Abdi Ahmed Ali Hassan Abdullahi Omar Yusuf Ismail Farah Abdirahman Mahad'),
  w('Fadumo Hodan Amina Asha Halima Sahra Ifrah Ayan Hawa Nimco Ubah Deqa'),
  w('Mohamed Ahmed Ali Hassan Abdi Farah Warsame Jama Osman Abdullahi Hussein Nur'));
def('zu', w('Sipho Thabo Bongani Themba Mandla Sibusiso Lwazi Siyabonga Lungelo Kagiso Tshepo Mpho Musa Andile Lethabo Tendai Farai Chipo'),
  w('Nomsa Thandiwe Zanele Nokuthula Lerato Palesa Ayanda Busisiwe Naledi Precious Nandi Zinhle Khanyisile Refilwe Dineo Rutendo'),
  w('Dlamini Nkosi Ndlovu Khumalo Mokoena Mahlangu Mthembu Zulu Ngcobo Sithole Shabalala Mkhize Mabaso Zwane Cele Ntuli Molefe Nkuna Moyo Banda Phiri Mwale'));
def('af', w('Johan Pieter Willem Hendrik Jacobus Gerrit Francois Riaan Danie Christo'),
  w('Anneke Elmarie Marietjie Annelie Riana Karin Liezl Elsabe Hester Ilse'),
  w('van_der_Merwe Botha Pretorius Nel du_Plessis van_Wyk Venter Smit Coetzee Steyn Joubert Fourie Kruger Visser Swanepoel'));

const mix = (...parts: [string, number][]): NameMix => parts.map(([id, w]) => ({ pool: P[id], w }));
const one = (id: string) => mix([id, 1]);

/** Country (Natural Earth name) → name mix. Countries not listed use English names. */
const COUNTRY: Record<string, NameMix> = {};
const set = (names: string, m: NameMix) => {
  for (const n of names.split('|')) COUNTRY[n] = m;
};
set('United Kingdom|Isle of Man|Jersey|Guernsey|Bermuda|Falkland Is.|Gibraltar|Jamaica|Bahamas|Barbados|Trinidad and Tobago|Grenada|Saint Lucia|St. Vin. and Gren.|Antigua and Barb.|St. Kitts and Nevis|Dominica|Cayman Is.|British Virgin Is.|Turks and Caicos Is.|Anguilla|Montserrat|Guyana|Fiji|Papua New Guinea|Solomon Is.|Vanuatu|Samoa|Tonga|Kiribati|Nauru|Tuvalu|Palau|Micronesia|Marshall Is.|Saint Helena|Pitcairn Is.', one('uk'));
set('Ireland', one('ie'));
set('Australia|New Zealand|Norfolk Island', mix(['uk', 0.8], ['cn', 0.06], ['in', 0.05], ['it', 0.03], ['gr', 0.02], ['vn', 0.02], ['ph', 0.02]));
set('France|Monaco|Fr. Polynesia|New Caledonia|Wallis and Futuna Is.|St. Pierre and Miquelon|St-Martin|St-Barthélemy|Haiti|Madagascar|Comoros|Seychelles|Mauritius|Djibouti', mix(['fr', 0.9], ['ma', 0.1]));
set('Germany|Austria|Liechtenstein', mix(['de', 0.86], ['tr', 0.08], ['pl', 0.03], ['ru', 0.03]));
set('Luxembourg', mix(['fr', 0.4], ['de', 0.3], ['pt', 0.3]));
set('Netherlands|Aruba|Curaçao|Sint Maarten|Suriname', mix(['nl', 0.88], ['tr', 0.05], ['ma', 0.05], ['id', 0.02]));
set('Italy|San Marino|Vatican|Malta', one('it'));
set('Spain|Andorra|Eq. Guinea', mix(['es', 0.9], ['ma', 0.05], ['mx', 0.05]));
set('Portugal|Cabo Verde|São Tomé and Principe|Guinea-Bissau|Timor-Leste', one('pt'));
set('Brazil', one('br'));
set('Angola|Mozambique', mix(['pt', 0.5], ['zu', 0.5]));
set('Mexico|Guatemala|Honduras|El Salvador|Nicaragua|Costa Rica|Panama|Cuba|Dominican Rep.|Puerto Rico|Colombia|Venezuela|Ecuador|Peru|Bolivia|Paraguay|Chile', one('mx'));
set('Argentina|Uruguay', mix(['mx', 0.75], ['it', 0.2], ['es', 0.05]));
set('Belize', mix(['mx', 0.5], ['uk', 0.5]));
set('Sweden|Åland', mix(['se', 0.88], ['fi', 0.04], ['ar', 0.05], ['pl', 0.03]));
set('Norway', mix(['no', 0.9], ['pl', 0.04], ['se', 0.03], ['so', 0.03]));
set('Denmark|Faeroe Is.|Greenland', mix(['dk', 0.93], ['tr', 0.03], ['de', 0.04]));
set('Iceland', one('is'));
set('Finland', mix(['fi', 0.94], ['se', 0.06]));
set('Estonia', mix(['ee', 0.72], ['ru', 0.28]));
set('Latvia', mix(['lv', 0.65], ['ru', 0.35]));
set('Lithuania', mix(['lt', 0.88], ['pl', 0.06], ['ru', 0.06]));
set('Poland', one('pl'));
set('Czechia|Slovakia', one('cz'));
set('Hungary', one('hu'));
set('Romania|Moldova', one('ro'));
set('Bulgaria', one('bg'));
set('Croatia|Serbia|Bosnia and Herz.|Montenegro|Slovenia|Macedonia', one('hr'));
set('Albania|Kosovo', one('al'));
set('Greece|Cyprus', one('gr'));
set('N. Cyprus|Turkey', one('tr'));
set('Russia|Belarus', one('ru'));
set('Ukraine', mix(['ua', 0.85], ['ru', 0.15]));
set('Georgia', one('ge'));
set('Armenia', one('am'));
set('Azerbaijan', one('az'));
set('Kazakhstan|Kyrgyzstan|Uzbekistan|Tajikistan|Turkmenistan|Mongolia', mix(['kz', 0.8], ['ru', 0.2]));
set('Saudi Arabia|United Arab Emirates|Qatar|Kuwait|Bahrain|Oman|Yemen|Iraq|Syria|Jordan|Lebanon|Palestine|Egypt|Sudan|S. Sudan|Libya', one('ar'));
set('Morocco|Algeria|Tunisia|W. Sahara|Mauritania', one('ma'));
set('Israel', mix(['he', 0.78], ['ar', 0.22]));
set('Iran', one('fa'));
set('Afghanistan', mix(['fa', 0.6], ['pk', 0.4]));
set('Pakistan|Maldives', one('pk'));
set('Bangladesh', one('bd'));
set('India|Nepal|Sri Lanka|Bhutan|Br. Indian Ocean Ter.', mix(['in', 0.86], ['pk', 0.14]));
set('China|Taiwan|Hong Kong|Macao', one('cn'));
set('Singapore', mix(['cn', 0.75], ['id', 0.13], ['in', 0.09], ['uk', 0.03]));
set('Malaysia|Brunei', mix(['id', 0.62], ['cn', 0.26], ['in', 0.08], ['uk', 0.04]));
set('Indonesia', one('id'));
set('Japan', one('jp'));
set('South Korea|North Korea', one('kr'));
set('Vietnam', one('vn'));
set('Thailand|Laos|Cambodia|Myanmar', one('th'));
set('Philippines|Guam|N. Mariana Is.', one('ph'));
set('Nigeria', one('ng'));
set('Ghana|Liberia|Sierra Leone', one('gh'));
set("Senegal|Mali|Guinea|Burkina Faso|Niger|Côte d'Ivoire|Togo|Benin|Gambia|Chad", one('sn'));
set('Cameroon|Gabon|Congo|Dem. Rep. Congo|Central African Rep.|Rwanda|Burundi', one('cd'));
set('Kenya|Tanzania|Uganda', one('ke'));
set('Ethiopia|Eritrea', one('et'));
set('Somalia|Somaliland', one('so'));
set('South Africa|Namibia', mix(['zu', 0.62], ['af', 0.18], ['uk', 0.15], ['in', 0.05]));
set('Botswana|Lesotho|eSwatini|Zimbabwe|Zambia|Malawi', one('zu'));
set('Canada', mix(['us', 0.4], ['uk', 0.3], ['in', 0.08], ['cn', 0.07], ['it', 0.05], ['de', 0.05], ['ph', 0.05]));
set('United States of America|U.S. Virgin Is.|American Samoa', mix(['us', 0.8], ['mx', 0.15], ['cn', 0.02], ['in', 0.02], ['vn', 0.01]));

/** Finer splits inside countries with more than one naming tradition. */
function regional(country: string, lng: number, lat: number): NameMix | null {
  if (country === 'United States of America') {
    const ca = lng < -114 && lat < 42;
    if (ca) return mix(['us', 0.48], ['mx', 0.36], ['cn', 0.05], ['vn', 0.04], ['ph', 0.04], ['in', 0.03]);
    if (lat < 37 && lng < -94) return mix(['us', 0.55], ['mx', 0.42], ['vn', 0.03]); // TX, NM, AZ, southern NV/UT/OK
    if (lng > -87.6 && lng < -79.8 && lat < 31) return mix(['us', 0.65], ['mx', 0.3], ['fr', 0.05]); // Florida
    if (lng > -104 && lng < -80 && lat >= 37) return mix(['us', 0.55], ['usmw', 0.35], ['mx', 0.1]); // Midwest
    if (lng >= -80 && lat >= 39) return mix(['us', 0.55], ['usne', 0.35], ['mx', 0.07], ['cn', 0.03]); // Northeast
    if (lng >= -125 && lat >= 42) return mix(['us', 0.75], ['usmw', 0.1], ['mx', 0.1], ['cn', 0.03], ['vn', 0.02]); // Northwest
    return mix(['us', 0.85], ['mx', 0.13], ['in', 0.02]);
  }
  if (country === 'Canada' && lng > -79.6 && lng < -57 && lat > 45 && lat < 63) {
    // Quebec, minus the Ottawa river's Ontario side.
    return mix(['qc', 0.85], ['uk', 0.08], ['ma', 0.04], ['ar', 0.03]);
  }
  if (country === 'Belgium') {
    const brussels = lng > 4.24 && lng < 4.49 && lat > 50.76 && lat < 50.92;
    return lat > 50.76 && !brussels ? mix(['nl', 0.92], ['ma', 0.05], ['tr', 0.03]) : mix(['fr', 0.88], ['ma', 0.08], ['it', 0.04]);
  }
  if (country === 'Switzerland') {
    if (lat < 46.45 && lng > 8.4) return one('it'); // Ticino
    if (lng < 7.15) return one('fr'); // Romandy
    return mix(['de', 0.85], ['it', 0.08], ['pt', 0.04], ['hr', 0.03]);
  }
  return null;
}

/** The name mix for a place. */
export function namesAt(lng: number, lat: number): NameMix {
  const c = countryAt(lng, lat);
  return regional(c, lng, lat) ?? COUNTRY[c] ?? one('uk');
}

export function pickPool(rng: Rng, m: NameMix): Pool {
  let t = 0;
  for (const p of m) t += p.w;
  let x = rng.next() * t;
  for (const p of m) if ((x -= p.w) < 0) return p.pool;
  return m[m.length - 1].pool;
}

export function firstName(rng: Rng, sex: 'M' | 'F', pool: Pool) {
  return rng.pick(sex === 'M' ? pool.m : pool.f);
}

/** A family name in its base (masculine) form. */
export function familyName(rng: Rng, pool: Pool) {
  return rng.pick(pool.s);
}

// Every family name (base and feminine) → its pool and base form, for children and spouses.
const bySurname = new Map<string, { pool: Pool; base: string }>();
for (const pool of Object.values(P))
  for (const s of pool.s) {
    if (!bySurname.has(s)) bySurname.set(s, { pool, base: s });
    if (pool.fem) {
      const f = pool.fem(s);
      if (!bySurname.has(f)) bySurname.set(f, { pool, base: s });
    }
  }

/** Every pool with this family name, accents ignored (Garcia is French, Filipino and, as García, Spanish). */
const plain = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const poolsBySurname = new Map<string, Pool[]>();
for (const pool of Object.values(P))
  for (const s of pool.s) {
    const forms = pool.fem ? [s, pool.fem(s)] : [s];
    for (const f of forms) {
      const k = plain(f);
      const l = poolsBySurname.get(k);
      if (!l) poolsBySurname.set(k, [pool]);
      else if (!l.includes(pool)) l.push(pool);
    }
  }

/** The pool a family name comes from, if it is one of ours. */
export function poolOf(last: string): Pool | undefined {
  return bySurname.get(last)?.pool ?? poolsBySurname.get(plain(last))?.[0];
}

/**
 * The tradition a child of this family is named in: of the cultures the name belongs to, one this
 * place has (weighted as it has them); else the name's first culture.
 */
export function familyPool(rng: Rng, last: string, local: NameMix): Pool | undefined {
  const ps = poolsBySurname.get(plain(last));
  if (!ps) return undefined;
  const here = local.filter((m) => ps.includes(m.pool));
  return here.length ? pickPool(rng, here) : ps[0];
}

/** A family name in the form for this sex (Kowalski / Kowalska, Ivanov / Ivanova, Jónsson / Jónsdóttir). */
export function surnameFor(last: string, sex: 'M' | 'F') {
  const e = bySurname.get(last);
  if (!e?.pool.fem) return last;
  return sex === 'F' ? e.pool.fem(e.base) : e.base;
}
