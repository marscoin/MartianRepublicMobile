import { marsAlert } from '../../components/MarsDialog';
import { uniqueCitizens } from '../../blue_modules/citizen-directory';
import { getCivicToken, useCivicSession } from '../../blue_modules/civic-api';
import React, { useEffect, useContext ,useState, useRef, useReducer} from 'react';
import { ScrollView, Platform,ActivityIndicator, Modal, Dimensions, Image, StyleSheet, View, Text, TouchableOpacity, I18nManager, FlatList, StatusBar } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { Icon } from 'react-native-elements';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import { requestCameraAuthorization } from '../../helpers/scan-qr';
import { useTheme } from '../../components/themes';
import LinearGradient from 'react-native-linear-gradient';
import { BlueText, BlueSpacing20, BluePrivateBalance } from '../../BlueComponents';
import { LightningLdkWallet, MultisigHDWallet, LightningCustodianWallet } from '../../class';
import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CheckBox } from 'react-native-elements';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { SentBackCard, useApplicationSentBack } from '../workspace/ApplicationSentBack';

const windowWidth = Dimensions.get('window').width;
const windowHeight = Dimensions.get('window').height;

const CitizenScreen = () => {
    const navigation = useNavigation();
    const { colors } = useTheme();
    const { wallets } = useContext(BlueStorageContext);
    const citizenPageRef = useRef(1);
    const publicPageRef = useRef(1);
    const applicantPageRef = useRef(1);
    const [userData, setUserData] = useState('');
    // An applicant whose application a citizen sent back is told why, above their status.
    const sentBack = useApplicationSentBack({ skip: !userData || userData.profile?.citizen === 1 });
    const initialState = {
        filterCitizen: true,
        filterPublic: false,
        filterApplicants: false,
        citizens: [],
        generalPublic: [],
        applicants: [],
        imageLoadErrors: {},
        isCitizen: false
      };
    const lastFetchedCitizens = useRef([]);
    const lastFetchedPublic = useRef([]);
    const route = useRoute();
    const imageLoadError = useRef({});
    const [modalVisible, setModalVisible] = useState(false);
    const [termsAccepted, setTermsAccepted] = useState(false);
    const [termsRequired, setTermsRequired] = useState(false);
    const [acceptingTerms, setAcceptingTerms] = useState(false);
    const [serviceError, setServiceError] = useState(false);
    const session = useCivicSession();

    async function fetchUser() {
        const token = await getCivicToken();
        const response = await axios.post("https://martianrepublic.org/api/scitizen", {
          }, {
          headers: {'Authorization': `Bearer ${token}`}
        })

        setUserData(response.data)
    }

    async function fetchTOSAccepted() {
        const token = await getCivicToken();
        const response = await axios.get('https://martianrepublic.org/api/eula', {
            headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
        });
        setTermsRequired(response.data.is_signed === false);
    }

    async function refreshCitizenServices() {
        setServiceError(false);
        try {
            await getCivicToken();
            await Promise.all([fetchUser(), fetchTOSAccepted()]);
        } catch {
            setServiceError(true);
        }
    }

    useEffect(() => {
        setUserData('');
        setTermsRequired(false);
        setTermsAccepted(false);
        setModalVisible(false);
        if (session.status === 'active') refreshCitizenServices();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session.address, session.status]);

    function martianReducer(state, action) {
        switch (action.type) {
            case 'SET_FILTER_CITIZEN':
                return { ...state, filterCitizen: true, filterPublic: false, filterApplicants: false };
            case 'SET_FILTER_PUBLIC':
                return { ...state, filterCitizen: false, filterPublic: true, filterApplicants: false };
            case 'SET_FILTER_APPLICANTS':
                return { ...state, filterCitizen: false, filterPublic: false, filterApplicants: true };
            case 'SET_CITIZENS':
                return {
                    ...state,
                    citizens: {
                        ...state.citizens, 
                        data: uniqueCitizens(action.payload)}
                };
            case 'SET_IS_CITIZEN':
                return { ...state, isCitizen: true };    
            case 'SET_GENERAL_PUBLIC':
                return {
                    ...state,
                    generalPublic: {
                        ...state.generalPublic, 
                        data: uniqueCitizens(action.payload)}
                };
            case 'SET_APPLICANTS':
                return { ...state, 
                    applicants: {
                        ...state.applicants,
                        data: uniqueCitizens([...(state.applicants?.data || []), ...action.payload.data]),
                    }
                }
            case 'SET_LAST_PAGE_APPLICANTS':
                return { ...state, lastPageApplicants: action.payload }; 
            case 'SET_IMAGE_LOAD_ERROR':
                const newState = { ...state };
                newState.imageLoadErrors[action.payload.id] = true; // Use a unique ID for each image
                return newState;
          default:
            throw new Error();
        }
      }

    const [state, dispatch] = useReducer(martianReducer, initialState);

    const fetchGeneralPublic = async () => {
        try {
            const response = await axios.get(`https://martianrepublic.org/api/feed/public?page=${publicPageRef.current}`)
            //console.log('GENERAL PUBLIC', response.data[6]) 

            // Check if new data is the same as the last fetched data
            if (JSON.stringify(lastFetchedPublic.current) === JSON.stringify(response.data)) {

                return; // Stop the fetching process as data is repeated
            }
            // Update the last fetched data
            lastFetchedPublic.current = response.data;
            // Dispatch new data to the reducer
            dispatch({ type: 'SET_GENERAL_PUBLIC', payload: response.data });
        } catch (error) {

        } finally {
        }
    }

    const fetchCitizens = async () => {
        try {
            const response = await axios.get(`https://martianrepublic.org/api/feed/citizen?page=${citizenPageRef.current}`);
            //console.log('CITIZENS', response.data[8]);
            // Check if new data is the same as the last fetched data
            if (JSON.stringify(lastFetchedCitizens.current) === JSON.stringify(response.data)) {

                return; // Stop the fetching process as data is repeated
            }
            // Update the last fetched data
            lastFetchedCitizens.current = response.data;
    
            // Dispatch new data to the reducer
            dispatch({ type: 'SET_CITIZENS', payload: response.data });
    
        } catch (error) {

        }
    };

    const fetchApplicants = async () => {
        try {
            const response = await axios.get(`https://martianrepublic.org/api/feed/applicant?page=${applicantPageRef.current}`);

            const sortedApplicants = response.data.data.sort((a, b) => {
                const countA = countMissingFields(a);
                const countB = countMissingFields(b);
                return countA - countB;
            });
            // Prepare the whole response object with the sorted data
            const updatedResponse = {
                ...response.data,
                data: sortedApplicants
            };
            dispatch({ type: 'SET_APPLICANTS', payload: updatedResponse });
            dispatch({ type: 'SET_LAST_PAGE_APPLICANTS', payload: response.data.last_page });
        } catch (error) {

        } finally {
        }
    };

    const getMissingFields = (applicant) => {
        const allFields = ["name", "shortbio", "avatar_link", "liveness_link"];
        const missingFields = new Set();
    
        if (!applicant || !applicant.citizen) {
            allFields.forEach(field => missingFields.add(field));
            return missingFields;
        }
    
        // Check if any part of the name is missing
        if (!applicant.citizen.firstname || !applicant.citizen.lastname || !applicant.citizen.displayname) {
            missingFields.add("name");
        }
    
        // Add field to missingFields if it's empty or missing
        allFields.forEach(field => {
            if (field !== "name" && !applicant.citizen[field]) {
                missingFields.add(field);
            }
        });
    
        return missingFields;
    };

    const countMissingFields = (applicant) => {
        let count = 0;
        // Check if the citizen object is present and proceed accordingly
        if (!applicant.citizen) {return 4}
        // Check each field in the citizen object and increment the count if the field is missing
        if (!applicant.citizen.firstname || !applicant.citizen.lastname || !applicant.citizen.displayname) {
            count++; // Treating any missing part of the name as one missing field
        }
        if (!applicant.citizen.shortbio) {count++}
        if (!applicant.citizen.avatar_link) {count++}
        if (!applicant.citizen.liveness_link) {count++}
        return count;
    };

    const hasAllFields = (applicant) => {
        if (!applicant.citizen) return false;
        return applicant.citizen.firstname && 
               applicant.citizen.lastname && 
               applicant.citizen.displayname && 
               applicant.citizen.shortbio && 
               applicant.citizen.avatar_link && 
               applicant.citizen.liveness_link;
    };
      
    useEffect(() => {
        // Check if any civic wallet matches a citizen's address
        const checkIfCitizen = () => {
            const isCitizen = wallets.some(wallet =>
                wallet.civic && (state.citizens.data || []).some(citizen => citizen.address === wallet._address)
            );

            if (isCitizen) {
                dispatch({ type: 'SET_IS_CITIZEN', payload: true });
            }
        };
        if (wallets.length > 0 && (state.citizens.data || []).length > 0) {
            checkIfCitizen();
        }
    }, [wallets, state.citizens]);

    useEffect(() => {
        fetchGeneralPublic()
        fetchApplicants()
        fetchCitizens()
    }, []); 

    const handleEndApplicantsReached = async () => {


        if (applicantPageRef.current < state.lastPageApplicants) {
          applicantPageRef.current += 1; // Prepare to fetch the next page

          await fetchApplicants(); // Fetch the next page of applicants
        } else {

        }
    };

    // The public and citizen endpoints return their complete directories.
    const handleEndCitizensReached = () => {};
    const handleEndPublicReached = () => {};

    const handleAcceptance = async () => {
        if (!termsAccepted || acceptingTerms) return;
        setAcceptingTerms(true);
        try {
            const token = await getCivicToken();
            await axios.get('https://martianrepublic.org/api/set/eula', {
                headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
            });
            setTermsRequired(false);
            setModalVisible(false);
        } catch {
            marsAlert('Terms not saved', 'We could not save your acceptance. Please check your connection and try again.');
        } finally {
            setAcceptingTerms(false);
        }
    };

  return (
    <SafeAreaView style={{flex: 1, marginBottom:-80}}> 
        {/* ////margin -80 sticks screen to the tabbar///// */}
        <View style={styles.root}>
            <ScrollView 
                style={styles.root}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ paddingBottom: 100 }}
            >
                <View style={styles.center}>
                    <Text style={styles.welcomeText}>Welcome to  </Text>
                    <Image style={styles.iconStyle} source={require('../../img/icon.png')} accessible={false} />
                </View>
                <Text style={styles.smallText}>MARTIAN CONGRESSIONAL REPUBLIC</Text>
                
                {session.address && (session.status !== 'active' || serviceError || termsRequired) && (
                    <View style={styles.serviceCard}>
                        <Text style={styles.serviceEyebrow}>CITIZEN SERVICES</Text>
                        <Text style={styles.serviceTitle}>{session.status === 'connecting' ? 'Connecting to the Republic' : termsRequired ? 'Your place in the Republic' : session.status === 'inactive' ? 'Account inactive' : 'Connection unavailable'}</Text>
                        <Text style={styles.serviceBody}>{termsRequired ? 'Review the terms to continue using citizen services.' : 'Your wallet stays available on this device.'}</Text>
                        {session.status !== 'connecting' && (
                            <TouchableOpacity accessibilityRole="button" style={styles.serviceAction} onPress={termsRequired ? () => setModalVisible(true) : refreshCitizenServices}>
                                <Text style={styles.serviceActionText}>{termsRequired ? 'REVIEW TERMS' : 'TRY AGAIN'}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                )}

                {sentBack && (
                    <View style={styles.sentBackCard}>
                        <SentBackCard
                            sentBack={sentBack}
                            onUpdate={({ part, reason }) => navigation.navigate('JoinGeneralPublicApplicationScreen', { sentBack: { part, reason } })}
                        />
                    </View>
                )}

                {/* ///////////APPLICATION BLOCK - JOIN MARS if new, CONTINUE if has application, WELCOME CITIZEN for ciitzens///////// */}
                {userData && (
                    <>
                    {/* ///////CITIZEN BLOCK//////// */}
                    {userData.profile.citizen === 1 ? (
                        <View style={{flex:1, marginTop: 30, marginHorizontal: 16}}>
                            <LinearGradient colors={['#FFB67D','#FF8A3E', '#FF7400']} style={styles.joinButtonGradient}>
                                <TouchableOpacity
                                    style={[styles.joinButton]}
                                    accessibilityRole="button"
                                    accessibilityLabel="Open civic ID"
                                    testID="OpenCivicID"
                                    onPress={() => navigation.navigate('CivicIDScreen', {user: userData})}
                                >
                                    <Text style={[styles.noWalletText, {paddingHorizontal: 8}]}>OPEN CIVIC ID</Text>
                                </TouchableOpacity>
                            </LinearGradient>
                            <View style={{flexDirection: 'row', marginTop: 16, gap: 12}}>
                                <TouchableOpacity
                                    style={{flex: 1, backgroundColor: '#1a1a1a', borderRadius: 16, paddingVertical: 20, alignItems: 'center', borderWidth: 1, borderColor: '#333'}}
                                    onPress={() => navigation.navigate('Proposals')}
                                >
                                    <MaterialCommunityIcons name="bank" size={26} color="#FF7400" style={{marginBottom: 4}} />
                                    <Text style={{fontFamily: 'ChakraPetch-Bold', fontSize: 13, color: '#fff'}}>CONGRESS</Text>
                                    <Text style={{fontFamily: 'ChakraPetch-Regular', fontSize: 11, color: '#666', marginTop: 2}}>Proposals & Voting</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    style={{flex: 1, backgroundColor: '#1a1a1a', borderRadius: 16, paddingVertical: 20, alignItems: 'center', borderWidth: 1, borderColor: '#333'}}
                                    onPress={() => navigation.navigate('PublicSquare')}
                                >
                                    <MaterialCommunityIcons name="forum" size={26} color="#FF7400" style={{marginBottom: 4}} />
                                    <Text style={{fontFamily: 'ChakraPetch-Bold', fontSize: 13, color: '#fff'}}>FORUM</Text>
                                    <Text style={{fontFamily: 'ChakraPetch-Regular', fontSize: 11, color: '#666', marginTop: 2}}>Public Feed</Text>
                                </TouchableOpacity>
                            </View>
                        </View>

                    /* ///////GENERAL PUBLIC BLOCK//////// */
                    ) : userData.profile.citizen === null && userData.profile.general_public === 1 ? (
                        <View style={{flex:1, alignItems: 'center', justifyContent:'center', marginTop: 40, marginHorizontal: 20}}> 
                        <View style ={{flexDirection:'row'}}>
                            <Text style={[styles.noWalletText, {marginBottom: 15,}]}>Status: </Text> 
                            <Text style={[styles.noWalletText, {marginBottom: 15, color: '#FF7400'}]}> PUBLIC MEMBER</Text>
                        </View>  
                        <View style ={{flexDirection:'row'}}>
                            <Text style={[styles.noWalletText, {marginBottom: 15,}]}>Next Step: </Text> 
                            <Text style={[styles.noWalletText, {marginBottom: 15, color: '#FF7400'}]}> GET ENDORSED!</Text>
                        </View>  
                        
                            <LinearGradient colors={['#FFB67D','#FF8A3E', '#FF7400']} style={[styles.joinButtonGradient, {marginTop: 20}]}>
                                <TouchableOpacity 
                                    style={[styles.joinButton]}
                                    onPress={() => navigation.navigate('ForumScreen')}
                                >
                                    <Text style={styles.noWalletText}>CITIZEN FORUM</Text>
                                </TouchableOpacity>
                            </LinearGradient>
                            <Text style={[styles.noWalletText, {marginTop: 30, fontSize: 12}]}>Join the Citizen Forum, introduce yourself, and earn endorsements to become a full citizen.</Text> 
                        </View>

                    /* ///////CONTINUE APPLICATION BLOCK//////// */
                    ) : userData.profile.has_application === 1 && userData.profile.citizen === null && userData.profile.general_public === null ? (
                        <View style={{flex:1, alignItems: 'center', justifyContent:'center', marginTop: 40}}>    
                            <View style={styles.noWallet}>
                                <Text style={[styles.noWalletText, {marginBottom: 15}]}>CONTINUE YOUR APPLICATION TO JOIN THE GENERAL MARTIAN PUBLIC</Text>
                                <LinearGradient colors={['#FFB67D','#FF8A3E', '#FF7400']} style={styles.joinButtonGradient}>
                                    <TouchableOpacity 
                                        style={[styles.joinButton]}
                                        onPress={() => navigation.navigate('JoinGeneralPublicApplicationScreen')}
                                    >
                                        <Text style={styles.noWalletText}>CONTINUE</Text>
                                    </TouchableOpacity>
                                </LinearGradient>
                            </View>  
                        </View>

                    /* ///////JOIN MARS BLOCK//////// */
                    ) : userData.profile.has_application === 0 && userData.profile.citizen === null && userData.profile.general_public === null ? (
                        <View style={{flex:1, alignItems: 'center', justifyContent:'center', marginTop: 40}}>    
                            <View style={styles.noWallet}>
                                <Text style={[styles.noWalletText, {marginBottom: 15}]}>SUBMIT YOUR APPLICATION TO JOIN THE GENERAL MARTIAN PUBLIC</Text>
                                <LinearGradient colors={['#FFB67D','#FF8A3E', '#FF7400']} style={styles.joinButtonGradient}>
                                    <TouchableOpacity 
                                        style={[styles.joinButton]}
                                        onPress={() => navigation.navigate('JoinGeneralPublicApplicationScreen')}
                                    >
                                        <Text style={styles.noWalletText}>JOIN MARS!</Text>
                                    </TouchableOpacity>
                                </LinearGradient>
                            </View>  
                        </View>
                    ) : null}
                    </>
                )}


                <Image style={styles.imageLG} source={require('../../img/sunrise.png')} />

                {/* ///////////FILTER BLOCK///////// */}
                <View style={styles.filterBlock}>
                    <TouchableOpacity
                        style={styles.filterButton}
                        onPress={() => {
                            dispatch({ type: 'SET_FILTER_CITIZEN' })
                        }}
                    >
                        <LinearGradient
                            colors={state.filterCitizen ? ['#FFB67D', '#FF8A3E', '#FF7400'] : ['#222225', '#222225']} // Change to grey gradient if inactive
                            style={state.filterCitizen ? styles.filterButtonGradientActive : styles.filterButtonGradientInactive}
                        >
                            <Text style={styles.filterButtonText}>CITIZENS</Text>
                        </LinearGradient>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={styles.filterButton}
                        onPress={() => {
                            dispatch({ type: 'SET_FILTER_PUBLIC' })
                        }}
                    >
                        <LinearGradient
                            colors={state.filterPublic ? ['#FFB67D', '#FF8A3E', '#FF7400'] : ['#222225', '#222225']} // grey gradient if inactive
                            style={state.filterPublic ? styles.filterButtonGradientActive : styles.filterButtonGradientInactive}
                        >
                            <Text style={styles.filterButtonText}>PUBLIC</Text>
                        </LinearGradient>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={styles.filterButton}
                        onPress={() => {
                            dispatch({ type: 'SET_FILTER_APPLICANTS' })
                        }}
                    >
                        <LinearGradient
                            colors={state.filterApplicants ? ['#FFB67D', '#FF8A3E', '#FF7400'] : ['#222225', '#222225']} // grey gradient if inactive
                            style={state.filterApplicants ? styles.filterButtonGradientActive : styles.filterButtonGradientInactive}
                        >
                            <Text style={styles.filterButtonText}>APPLICANTS</Text>
                        </LinearGradient>
                    </TouchableOpacity>
                </View>

                {state.filterCitizen &&
                    <View style={styles.citizensContainer}>
                        {state.citizens.data && 
                        <FlatList
                            key={'citizens-list'}
                            data={state.citizens.data}
                            extradata={state.citizens.data}
                            renderItem={({ item, index }) => (
                                <TouchableOpacity 
                                    key={`${item.userid}-${index}`} 
                                    style={styles.citizenItem}
                                    onPress={() => navigation.navigate('IndividualCitizenScreen',{person: item})}
                                >
                                    <Image
                                        source={state.imageLoadErrors[item.id] ? require('../../img/genericprofile.png') : !item.user.citizen.avatar_link ? require('../../img/genericprofile.png'):{ uri: item.user.citizen.avatar_link }}
                                        style={styles.citizenImage} 
                                        onError={() => dispatch({ type: 'SET_IMAGE_LOAD_ERROR', payload: { id: item.id } })}
                                    />
                                    <View style={{ marginHorizontal: 5, width: windowWidth * 0.45 }}>
                                        <Text numberOfLines={2} style={styles.citizenName}>{item.user.fullname}</Text>
                                        <Text numberOfLines={1} style={styles.citizenAddress}>Address: {item.address.slice(0,9)}</Text>
                                        <Text numberOfLines={1} style={styles.citizenDate}>Citizen since: {new Date(item.mined).toLocaleDateString()}</Text>
                                    </View>
                                    {item.user.profile && item.user.profile.endorse_cnt 
                                        ? (
                                            <View style={{ marginHorizontal: 10, width: windowWidth * 0.20, alignItems: 'center', justifyContent: 'center' }}>
                                                <Text numberOfLines={1} style={styles.endorsTxt1}>ENDORSEMENTS</Text>
                                                <Text style={[styles.citizenName, { fontSize: 22, marginTop: 5 }]}>
                                                    {String(item.user.profile.endorse_cnt)}
                                                </Text>
                                            </View>
                                        ) : (
                                            <View style={{ marginHorizontal: 10, width: windowWidth * 0.20, alignItems: 'center', justifyContent: 'space-evenly' }}>
                                                <Text numberOfLines={1} style={[styles.endorsTxt1, { marginBottom: 8 }]}>FOUNDER</Text>
                                                <Icon name="medal" type="material-community" color="#FF7400" />
                                            </View>
                                        )
                                    }

                                </TouchableOpacity>
                            )}
                            keyExtractor={(item, index) => `${item.userid}-${index}`}
                            onEndReached={handleEndCitizensReached}
                            onEndReachedThreshold={0.5} 
                            scrollEnabled={false}
                        />
                        }
                    </View>
                }

                {state.filterPublic &&
                    <View style={styles.citizensContainer}>
                        {state.generalPublic.data &&  
                        <FlatList
                            key={'public-list'}
                            data={state.generalPublic.data}
                            extradata={state.generalPublic.data}
                            renderItem={({ item }) => (
                                <TouchableOpacity 
                                    style={[styles.citizenItem, {justifyContent:'flex-start'}]}
                                    onPress={() => navigation.navigate('IndividualCitizenScreen',{person: item})}
                                >
                                    <Image    
                                        source={
                                            state.imageLoadErrors[item.id] || !item.user.citizen || !item.user.citizen.avatar_link
                                                ? require('../../img/genericprofile.png')
                                                : { uri: item.user.citizen.avatar_link }
                                        }
                                        style={styles.citizenImage} 
                                        onError={() => dispatch({ type: 'SET_IMAGE_LOAD_ERROR', payload: { id: item.id } })}
                                    />
                                    <View style={{ marginHorizontal: 5, width: windowWidth * 0.45 }}>
                                        <Text numberOfLines={2} style={styles.citizenName}>{item.user.fullname}</Text>
                                        <Text numberOfLines={1} style={styles.citizenAddress}>Address: {item.address.slice(0,9)}</Text>
                                        <Text numberOfLines={1} style={styles.citizenDate}>Joined: {new Date(item.created_at).toLocaleDateString()}</Text>
                                    </View>
                                    
                                    {userData && userData.profile && userData.profile.citizen === 1 &&
                                        <View style ={{alignItems:'center', justifyContent: 'center'}}>
                                            {item.user.profile.citizen === null &&  ////if user is not a citizen - show ENDORSE button
                                                <View style={{ marginHorizontal: 10, width: windowWidth * 0.20, alignSelf: 'center', justifyContent: 'center' }}>
                                                    <TouchableOpacity 
                                                        style ={styles.endorseButton}
                                                        onPress = {() => navigation.navigate('EndorseConfirmationScreen',{person: item})}
                                                    >
                                                        <Text style={styles.endorsTxt}>ENDORSE</Text>
                                                    </TouchableOpacity>  
                                                    {/* <Text style={styles.endorsTxt}>{item.user.profile.endorse_cnt}</Text> */}
                                                </View>
                                            }
                                        </View>
                                    }
                                    {item.user.profile.citizen === 1 && ////if user is a citizen - show checkbox
                                    <View style={{ marginHorizontal: 10, width: windowWidth * 0.20, alignItems: 'center', justifyContent: 'center' }}>
                                        <Icon name="check-circle" type="material-community" color="#FF7400" />
                                    </View>}
                                </TouchableOpacity>
                            )}
                            keyExtractor={(item, index) => `${item.userid}-${index}`} // Use userid as the key
                            onEndReached={handleEndPublicReached}
                            onEndReachedThreshold={0.5} 
                            scrollEnabled={false}
                        />
                        }
                    </View>
                } 

                {state.filterApplicants &&
                    <View style={styles.citizensContainer}>
                        <FlatList
                            key={'applicants-list'}
                            data={state.applicants.data}
                            extraData={state.applicants.data}
                            renderItem={({ item }) => {
                                const missingFields = getMissingFields(item);
                                const allFieldsPresent = hasAllFields(item);
                                return (
                                    <TouchableOpacity 
                                        key={item.userid} 
                                        style={styles.citizenItem}
                                        //onPress={() => navigation.navigate('IndividualApplicantScreen',{person: item})}
                                        onPress={() => navigation.navigate('IndividualApplicantScreen',{person: item})}
                                    >
                                        <View style={{ flex: 1, flexDirection: 'row' }}>
                                            <View style={{justifyContent: 'center', width: '56%', marginLeft: 10 }}>
                                                <Text numberOfLines={2} style={styles.citizenName}>{item.fullname}</Text>
                                                {item.citizen && item.citizen.public_address &&  <Text numberOfLines={2} style={styles.citizenAddress}>Address: {item.citizen.public_address.slice(0,9)}</Text>}
                                                {item.citizen && item.citizen.updated_at && <Text numberOfLines={2} style={styles.citizenAddress}>Last update: {new Date(item.citizen.updated_at).toLocaleDateString()}</Text>}
                                            </View>
                                            <View style={{ alignItems: 'flex-start', marginLeft: 5 }}>
                                                {["name", "shortbio", "avatar_link", "liveness_link"].map((field, index) => (
                                                    <View key={index} style={{ flexDirection: 'row', alignItems: 'center', marginVertical: 2 }}>
                                                        <View style={{
                                                            width: 6,
                                                            height: 6,
                                                            borderRadius: 3,
                                                            backgroundColor: missingFields.has(field) ? 'white' : '#67FC58',
                                                        }}/>
                                                        <Text numberOfLines={1} style={[styles.missingFieldsText, { marginLeft: 5 }]}>
                                                            {field.charAt(0).toUpperCase() + field.slice(1).replace("_link", "").replace("_", " ")}
                                                        </Text>
                                                    </View>
                                                ))}
                                            </View>
                                            {allFieldsPresent && (
                                                    <TouchableOpacity 
                                                        style={styles.completeButton}
                                                        onPress={() => navigation.navigate('SendWithAddress',{address: item.address, name: item.fullname})}
                                                    >
                                                        {/* <Text style={styles.donateText}>
                                                            DONATE
                                                        </Text> */}
                                                        <Icon name="arrow-right-bold-hexagon-outline" size={33} type="material-community" color={colors.outgoingForegroundColor} />
                                                        {/* <Image style={styles.marscoinStyle} source={require('../../img/marscoin.png')} accessible={false} /> */}
                                                    </TouchableOpacity>
                                                )}
                                        </View>
                                    </TouchableOpacity>
                                );
                            }}
                            keyExtractor={(item, index) => `${item.userid}-${index}`}
                            onEndReached={handleEndApplicantsReached}
                            onEndReachedThreshold={0.5}
                            scrollEnabled={false}
                        />
                    </View>
                }
            </ScrollView>

            {/* //////Terms of Service ////// */}
            <Modal
                    animationType="slide"
                    transparent={true}
                    visible={modalVisible}
                    onRequestClose={() => {
                        setModalVisible(!modalVisible);
                    }}
                >
                    <View style={styles.modalView}>
                        <ScrollView style={{ minHeight: 200 }}>
                            <Text style={styles.header}>Terms of Service</Text>
                            <Text style={styles.header}>Introduction</Text>
                            <Text style={styles.tosText}>Welcome to the Martian Congressional Republic, an innovative decentralized blockchain-based governance system and its reference implementation. By visiting, accessing, or using our services, you consent to the policies and practices described in these terms and contiditions, so please review them thoroughly. Should you find any policies or practices described here unacceptable, please refrain from using our services. References to "we", "us", or "our" in this Privacy Policy refer to the Marscoin Foundation, Inc. (Non-Profit) and any of its affiliates.</Text>
                            <Text style={styles.header}>Preliminary Notice</Text>
                            <Text style={[styles.header, {color: "white"}]}>PLEASE READ AND ACCEPT THESE TERMS OF SERVICE ("TERMS") CAREFULLY BEFORE USING THE SERVICES.</Text>
                            <Text style={styles.header}>1. Acceptance of Terms</Text>
                            <Text style={styles.tosText}>By accessing or using the Martian Republic website, mobile application, wallet services, and any other features, content, or applications offered by The Marscoin Foundation, Inc. and its affiliates (collectively, the "Services"), whether as a guest or registered user, you agree to be bound by these Terms of Service. These Terms constitute a legally binding agreement between you and The Marscoin Foundation, Inc. ("Company," "we," "us," or "our").</Text>
                            <Text style={styles.header}>2. Service Description and Eligibility</Text>
                            <Text style={styles.tosText}>2.1. The Services provide a decentralized platform for blockchain-based community engagement, cryptocurrency wallet functionality, and Mars-focused governance participation through both web and mobile interfaces. 2.2. You must be at least thirteen (13) years of age to use the Services. If you are under 18 years of age, you may only use the Services under the supervision of a parent or legal guardian who agrees to be bound by these Terms. 2.3. When registering for the Services, you agree to provide accurate, current, and complete information. You are responsible for maintaining the confidentiality of your account credentials and for all activities that occur under your account.</Text>
                            <Text style={styles.header}>3. Cryptocurrency Wallet Services</Text>
                            <Text style={styles.tosText}>3.1. Non-Custodial Nature. The Services include non-custodial wallet functionality. You expressly acknowledge and agree that: a) We do not store, send, or receive Marscoin or other digital assets; b) All transactions occur on the Marscoin blockchain, which is not controlled by us; c) We do not have access to your private keys or seed phrases; d) We cannot recover or reset your seed phrase under any circumstances.</Text>
                            <Text style={styles.header}>4. User-Generated Content</Text>
                            <Text style={styles.tosText}>4.1. "User Content" means any content, materials, or information that users submit, post, or transmit through the Services, including but not limited to profile information, comments, discussions, proposals, votes, images, media, and other communications or submissions. 4.2. By submitting User Content, you grant Company a worldwide, non-exclusive, royalty-free, perpetual, irrevocable, and fully sublicensable right to use, reproduce, modify, adapt, publish, translate, create derivative works from, distribute, and display such User Content in any media format.</Text>
                            <Text style={styles.header}>5. Content Moderation and Enforcement</Text>
                            <Text style={styles.tosText}>5.1. Company maintains the right to monitor User Content, remove or refuse any User Content, restrict or terminate access to the Services, and disclose user information when required by law. 5.2. The Services provide mechanisms for users to flag inappropriate content, block, and report violations of these Terms. 5.3. Company commits to reviewing reported content within twenty-four (24) hours of receipt and taking appropriate action.</Text>
                            <Text style={styles.header}>6. Public Nature of Blockchain Data</Text>
                            <Text style={styles.tosText}>6.1. You acknowledge and agree that all blockchain transactions are public, User Content posted through the Services is publicly accessible, and no expectation of privacy exists for on-chain activities. 6.2. You understand that blockchain transactions are permanent and cannot be deleted, public content may be indexed by search engines, and content may persist even after account deletion.</Text>
                            <Text style={styles.header}>7. Limitation of Liability</Text>
                            <Text style={styles.tosText}>7.1. THE SERVICES ARE PROVIDED "AS IS" AND "AS AVAILABLE" WITHOUT WARRANTIES OF ANY KIND, WHETHER EXPRESS OR IMPLIED. 7.2. Company is not responsible for lost or stolen cryptocurrency, unauthorized wallet access, user error in transactions, network fees or delays, or any financial losses incurred through use of the Services.</Text>
                            <Text style={styles.header}>8. Intellectual Property Rights</Text>
                            <Text style={styles.tosText}>8.1. The Services and all associated intellectual property rights are owned exclusively by Company or its licensors and are protected by copyright, trademark, patent, trade secret, and other intellectual property laws. 8.2. Subject to your compliance with these Terms, Company grants you a limited, non-exclusive, non-transferable, non-sublicensable license to access and use the Services for their intended purpose.</Text>
                            <Text style={styles.header}>9. Termination and Account Deletion</Text>
                            <Text style={styles.tosText}>9.1. Company may terminate or suspend your access to the Services immediately upon breach of these Terms, for any conduct deemed harmful to other users, for illegal activities, or for any reason at Company's sole discretion. 9.2. You may request account deletion at any time through the Services. 9.3. Upon termination or account deletion, your right to access the Services will cease immediately, though public blockchain data and transactions will remain permanent.</Text>
                            <Text style={styles.header}>10. Dispute Resolution</Text>
                            <Text style={styles.tosText}>10.1. Prior to initiating formal proceedings, users agree to attempt good faith negotiations and provide written notice of disputes. 10.2. Any dispute not resolved informally shall be resolved through binding arbitration conducted by JAMS in San Francisco, California.</Text>
                            <Text style={styles.header}>11. Governing Law</Text>
                            <Text style={styles.tosText}>11.1. These Terms shall be governed by and construed in accordance with the laws of the State of California, United States, without regard to its conflict of law provisions.</Text>
                            <Text style={styles.header}>12. Modifications to Terms</Text>
                            <Text style={styles.tosText}>12.1. Company reserves the right to modify these Terms at any time, for any reason, without prior notice, at its sole discretion. 12.2. Material changes will be notified through the Services, and continued use constitutes acceptance of modified Terms.</Text>
                            <Text style={styles.header}>13. Prohibited Conduct</Text>
                            <Text style={styles.tosText}>13.1. Objectionable Content: You agree not to use the Services to create, upload, transmit, distribute, or store any content that is unlawful, offensive, defamatory, libelous, harassing, invasive of privacy, abusive, threatening, harmful, vulgar, obscene, or otherwise objectionable. This includes, but is not limited to, content that promotes racism, bigotry, hatred, or physical harm of any kind against any group or individual. 13.2. Abusive Behavior: Engaging in abusive or disruptive behavior is strictly prohibited. This includes: Harassing, stalking, or threatening other users; Participating in or promoting any activities that interrupt or attempt to interrupt the operation of the Services; Using the Services to send unauthorized advertising or communications. 13.3. Enforcement: We reserve the right to take appropriate action against any user for any unauthorized use of the Services, including civil, criminal, and injunctive redress and the termination of any user’s use of the Services. Any use of the system and our services that violates these terms may result in, among other things, termination or suspension of your rights to use the Services. 13.4. Reporting: If you encounter any objectionable content or abusive behavior while using the Services, please report it to us immediately at support@martianrepublic.org.</Text>
                            <Text style={styles.header}>14. Contact Information</Text>
                            <Text style={styles.tosText}>For support: support@martianrepublic.org</Text>
                            <Text style={styles.tosText}>For legal notices: legal@martianrepublic.org</Text>
                        </ScrollView>
                        <View style={styles.checkboxContainer}>
                            <CheckBox
                                checked={termsAccepted}
                                onPress={() => setTermsAccepted(!termsAccepted)}  
                                checkedColor='#FF8A3E'
                                uncheckedColor='#FFB67D'
                                containerStyle={styles.checkbox}  
                            />
                            <Text style={styles.label} onPress={() => setTermsAccepted(!termsAccepted)}>I accept the terms of service</Text>
                        </View>
                        <LinearGradient colors={termsAccepted ? ['#FFB67D','#FF8A3E', '#FF7400'] : ['#ccc', '#bbb', '#aaa']} style={[styles.joinButtonGradient, {marginBottom: 40}]}>
                            <TouchableOpacity
                                disabled={!termsAccepted || acceptingTerms}  // Disable button when terms are not accepted
                                style={[styles.joinButton, {width: 200, opacity: termsAccepted ? 1 : 0.5}]}  // Conditional opacity for disabled state
                                onPress={handleAcceptance}
                            >
                                <Text style={styles.buttonText}>{acceptingTerms ? 'Saving…' : 'Continue'}</Text>
                            </TouchableOpacity>
                        </LinearGradient>
                        <TouchableOpacity accessibilityRole="button" onPress={() => setModalVisible(false)} style={{ padding: 16 }}>
                            <Text style={styles.serviceBody}>Review later</Text>
                        </TouchableOpacity>
                    </View>
                </Modal>
        </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  sentBackCard: { marginTop: 30, marginHorizontal: 16 },
  serviceCard: { marginHorizontal: 20, marginTop: 24, padding: 20, backgroundColor: '#141416', borderWidth: 1, borderColor: '#34302D', borderRadius: 16 },
  serviceEyebrow: { fontFamily: 'ChakraPetch-Bold', color: '#FF924D', fontSize: 11, letterSpacing: 2, marginBottom: 10 },
  serviceTitle: { fontFamily: 'ChakraPetch-SemiBold', color: '#F6F3F0', fontSize: 21, marginBottom: 8 },
  serviceBody: { fontFamily: 'ChakraPetch-Regular', color: '#B7B1AC', fontSize: 15, lineHeight: 22 },
  serviceAction: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: 12 },
  serviceActionText: { fontFamily: 'ChakraPetch-Bold', color: '#FF924D', fontSize: 13, letterSpacing: 1 },
    root: {
        flex:1,
    },
    center: {
        marginTop: 20,
        height:80,
        flexDirection:'row',
        marginHorizontal: 16,
        justifyContent:'center',
        alignItems:'center'
    },
    welcomeText: {
        color:'white', 
        textAlign: 'center',
        justifyContent:'center',
        fontSize: 24,
        fontFamily: 'ChakraPetch-Bold',
        marginTop: 30
    },
    smallText: {
        color:'white', 
        textAlign: 'center',
        justifyContent:'center',
        fontSize: 10,
        fontFamily: 'ChakraPetch-SemiBold',
        letterSpacing: 1.5, 
    },
    buttonText: {
        color:'white', 
        textAlign: 'center',
        fontSize: 18,
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.5, 
    },
    joinButton: {
        height: 60,
        borderRadius: 20,
        marginHorizontal: 20,
        justifyContent:'center',
    },
    joinButtonGradient: {
        height: 60,
        borderRadius: 20,
        marginHorizontal: 20,
    },
    iconStyle: {
        width:80,
        maxHeight: 80,
        marginTop: 30,
    },
    marscoinStyle: {
        width: 33,
        maxHeight: 33,
        marginTop: 3
    },
    itemRoot: {
        backgroundColor: 'transparent',
        padding: 10,
        marginVertical: 17,
    },
    image: {
        width: 50,
        height: 45,
        position: 'absolute',
        bottom: 0,
        right: 0,
    },
    imageLG: {
        width: '100%',
        height: 100,
        marginTop: 0
    },
    transparentText: {
        backgroundColor: 'transparent',
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.5, 
    },
    label: {
        backgroundColor: 'transparent',
        fontSize: 14,
        color: '#fff',
        writingDirection: I18nManager.isRTL ? 'rtl' : 'ltr',
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.5, 
    },
    balance: {
        backgroundColor: 'transparent',
        fontWeight: 'bold',
        fontSize: 20,
        writingDirection: I18nManager.isRTL ? 'rtl' : 'ltr',
        color: '#fff',
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.1, 
    },
    gradient: {
        padding: 15,
        borderRadius: 10,
        minHeight: 30,
        width: 120,
        elevation: 5,
    },
    noWallet: {
        height: 200,
        borderRadius: 20,
        borderWidth: 1,
        borderColor: '#FF7400',
        borderStyle:'dashed',
        marginHorizontal: 20,
        alignItems:'center',
        justifyContent: 'center', 
        padding:30,
        marginBottom: 30,
    },
    citizenID: {
        height: 170,
        flexDirection:'row',
        width: windowWidth * 0.9,
        borderRadius: 20,
        //borderColor: '#FF7400',
        backgroundColor: '#684526',
        marginHorizontal: 20,
        alignItems:'center',
        justifyContent: 'center', 
        padding:30,
        shadowColor: "#000",
                  shadowOffset: {
                    width: 0,
                    height: 3,
                  },
                  shadowOpacity: 0.35,
                  shadowRadius: 3.65,
                  elevation: 8,
    },
    noWalletText: {
        color:'white', 
        textAlign: 'center',
        fontSize: 18,
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.1, 
    },
    filterButton: {
        flex: 1,
        minHeight: 44,
        borderRadius: 10,
        justifyContent:'center',
        alignItems:'center',
        padding: 5
    },
    filterButtonText: {
        color:'white', 
        fontSize: 10,
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.5, 
    },
    filterButtonGradientActive: {
        minHeight: 36,
        borderRadius: 10,
        paddingHorizontal: 10,
        paddingVertical: 5,
        justifyContent:'center',
        alignItems:'center',
    },
    filterButtonGradientInactive: {
        minHeight: 36,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 10,
        justifyContent:'center',
        alignItems:'center',
        backgroundColor: '#B0B0B0', // Grey color for inactive state
    },
    filterBlock: {
        flex:1, 
        width:'100%',
        alignItems: 'center', 
        justifyContent:'space-around',
        flexDirection:'row',
        borderWidth: 1,
        borderBottomWidth: 0.5,
        borderColor: '#343034',
        padding: 10,
        borderTopRightRadius: 10,
        borderTopLeftRadius: 10
    },
    citizensContainer: {
        flex: 1, 
        width: windowWidth,
        borderWidth: 0.5,
        borderColor: '#343034',
      },
    citizenItem: {
        flexDirection: 'row',
        alignItems: 'center',
        borderBottomWidth: 0.3,
        borderColor: '#343034',
        padding: 10,
        width: windowWidth,
    },
    citizenItemID: {
        alignItems: 'center',
        padding: 10,
    },
    citizenImage: {
        width: windowWidth * 0.19,
        height: windowWidth * 0.19,
        marginHorizontal: 5,
        borderRadius: 10
    },
    citizenImageID: {
        width: windowWidth * 0.25,
        height: windowWidth * 0.25,
        borderRadius: 10
    },
    citizenAddress: {
        fontSize: 12,
        color: '#FFF',
        marginTop: 5,
        fontFamily: 'ChakraPetch-Regular',
        letterSpacing: 1.2,
    },
    missingFieldsText: {
        fontSize: 10,
        color: '#FFF',
        marginTop: 3,
        fontFamily: 'ChakraPetch-Regular',
    },
    donateText: {
        fontSize: 9,
        color: '#FFF',
        fontFamily: 'ChakraPetch-Bold',
    },
    citizenDate: {
        fontSize: 12,
        color: '#AAA',
        marginTop: 5,
        fontFamily: 'ChakraPetch-Regular',
    },
    citizenName: {
        fontSize: 18,
        color:  '#FF7400',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"500",
        letterSpacing: 1.1, 
    },
    endorsTxt1: {
        fontSize: 8,
        color:  '#FF7400',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"500",
    },
    endorsTxt: {
        fontSize: 8.5,
        color:'white',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"500",
    },
    endorseButton: {
        borderColor:  '#FF7400',
        borderWidth: 1,
        borderRadius: 10,
        backgroundColor:'#FF7400',
        paddingHorizontal: 10,
        paddingVertical: 5,
        alignItems: 'center',
        justifyContent: 'center'
    },
    completeButton: {
        height: 60,
        alignSelf:'center',
        alignItems:'center',
        justifyContent: 'center',
        paddingVertical: 10,
        paddingHorizontal: 8,
        borderRadius: 16,
        marginLeft: 20,  // Push the button to the far right
    },
    modalView: {
        marginTop: 70,
        flex: 1,
        backgroundColor: "black",
        borderRadius: 20,
        padding: 20,
        alignItems: "center",
    },
    checkboxContainer: {
        flexDirection: "row",
        marginBottom: 6,
    },
    checkbox: {
        alignSelf: "center",
    },
    label: {
        color: '#FF8A3E',
        fontFamily: 'ChakraPetch-Bold',
        alignSelf: "center",
        fontSize: 12
    },
    header: {
        color: '#FF8A3E', 
        marginVertical: 5,
        fontSize: 12,
        fontFamily: 'ChakraPetch-Bold',
        letterSpacing: 1.5, 
    },
    tosText: {
        color:'white', 
        fontSize: 9,
    },
});

export default CitizenScreen;
